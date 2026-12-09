-- ════════════════════════════════════════════════════════════════════════════
-- 088 — Finanzas (Administración, 09/12/2026).
--
-- Pedido del dueño de Apart CBA: una sección de Finanzas adentro de
-- Administración con el resultado del mes ahora que se cargan los gastos, los
-- gastos fijos y los sueldos, y etiquetas en todos los lugares donde se carga
-- un gasto, que Tex pone solo (por el nombre o el comprobante) y pregunta
-- cuando duda. Finanzas la ven sólo las personas que se anotan acá (en Apart:
-- los dos socios y el dueño de la plataforma), no un rol.
--
-- Al 09/12/2026 Apart tenía 186 gastos cargados y NINGUNO con rubro: el
-- catálogo de la 084 nunca se creó y todo se carga desde Caja con la categoría
-- gruesa. Las etiquetas SON esos rubros (`admin_categories`, la palabra de la
-- pantalla cambia): no hay dos clasificaciones que puedan contradecirse.
--
-- Todo es ADITIVO. Caja sigue siendo el libro de la plata: un gasto fijo o un
-- sueldo pagado es un `cash_movements` de salida; acá sólo se guarda a qué
-- compromiso y a qué mes corresponde. Mismo borde de seguridad que la 084:
-- tablas con RLS sin políticas y sin permisos para el navegador.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Etiquetas: de gasto o de ingreso, y cómo cuentan en el resultado ────
ALTER TABLE apartcba.admin_categories
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'gasto',
  ADD COLUMN IF NOT EXISTS nature text NOT NULL DEFAULT 'variable',
  ADD COLUMN IF NOT EXISTS hint text;

ALTER TABLE apartcba.admin_categories DROP CONSTRAINT IF EXISTS admin_categories_kind_check;
ALTER TABLE apartcba.admin_categories
  ADD CONSTRAINT admin_categories_kind_check CHECK (kind IN ('gasto', 'ingreso'));

-- fijo = se paga todos los meses (sueldos, oficina, sistemas); variable = sube
-- y baja con el trabajo; fuera = plata que se mueve pero no es ganancia ni
-- gasto (retiros y aportes de socios, garantías, cambio de moneda).
ALTER TABLE apartcba.admin_categories DROP CONSTRAINT IF EXISTS admin_categories_nature_check;
ALTER TABLE apartcba.admin_categories
  ADD CONSTRAINT admin_categories_nature_check CHECK (nature IN ('fijo', 'variable', 'fuera'));

ALTER TABLE apartcba.admin_categories DROP CONSTRAINT IF EXISTS admin_categories_hint_check;
ALTER TABLE apartcba.admin_categories
  ADD CONSTRAINT admin_categories_hint_check CHECK (hint IS NULL OR length(hint) <= 200);

-- Las etiquetas de ingreso tienen su propio grupo.
ALTER TABLE apartcba.admin_categories DROP CONSTRAINT IF EXISTS admin_categories_group_key_check;
ALTER TABLE apartcba.admin_categories
  ADD CONSTRAINT admin_categories_group_key_check CHECK (
    group_key IN ('operacion', 'servicios', 'personal', 'impuestos', 'comercial', 'administracion', 'financieros', 'otros', 'ingresos')
  );

COMMENT ON COLUMN apartcba.admin_categories.kind IS 'gasto | ingreso. En pantalla se llaman «etiquetas».';
COMMENT ON COLUMN apartcba.admin_categories.nature IS 'fijo | variable | fuera (no cuenta en el resultado: retiros, aportes, garantías).';
COMMENT ON COLUMN apartcba.admin_categories.hint IS 'Qué entra en la etiqueta, en una línea: lo lee la persona y lo lee Tex al etiquetar.';

-- ─── 2. Quién etiquetó cada movimiento (y la duda de Tex, si la tuvo) ───────
-- La etiqueta en sí vive en cash_movements.admin_category_id (084). Esta tabla
-- guarda de dónde salió y, cuando Tex no estuvo seguro, la pregunta con sus
-- opciones: «¿Lavandería o Limpieza?». Borrar el movimiento borra la fila.
CREATE TABLE IF NOT EXISTS apartcba.admin_movement_labels (
  movement_id uuid PRIMARY KEY REFERENCES apartcba.cash_movements(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('etiquetado', 'duda', 'error')),
  source text CHECK (source IN ('persona', 'tex', 'regla', 'comprobante', 'fijo')),
  confidence text CHECK (confidence IN ('alta', 'media', 'baja')),
  reason text CHECK (reason IS NULL OR length(reason) <= 240),
  question text CHECK (question IS NULL OR length(question) <= 240),
  options uuid[] NOT NULL DEFAULT '{}',
  attempts smallint NOT NULL DEFAULT 0,
  cost_usd numeric(10, 6) NOT NULL DEFAULT 0,
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_movement_labels_doubts
  ON apartcba.admin_movement_labels (organization_id, updated_at DESC) WHERE status = 'duda';
CREATE INDEX IF NOT EXISTS idx_admin_movement_labels_errors
  ON apartcba.admin_movement_labels (organization_id) WHERE status = 'error';
CREATE INDEX IF NOT EXISTS idx_admin_movement_labels_cost
  ON apartcba.admin_movement_labels (organization_id, created_at) WHERE cost_usd > 0;

-- ─── 3. Gastos fijos y sueldos: lo que se paga todos los meses ──────────────
CREATE TABLE IF NOT EXISTS apartcba.admin_recurring (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('fijo', 'sueldo')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  category_id uuid REFERENCES apartcba.admin_categories(id) ON DELETE SET NULL,
  -- fijo: siempre lo mismo; variable: cambia cada mes (la luz); por_hora: horas × valor.
  pay_mode text NOT NULL DEFAULT 'fijo' CHECK (pay_mode IN ('fijo', 'variable', 'por_hora')),
  amount numeric(14, 2) CHECK (amount IS NULL OR amount >= 0),
  hourly_rate numeric(14, 2) CHECK (hourly_rate IS NULL OR hourly_rate > 0),
  currency text NOT NULL DEFAULT 'ARS' REFERENCES apartcba.currencies(code),
  due_day smallint CHECK (due_day IS NULL OR due_day BETWEEN 1 AND 31),
  account_id uuid REFERENCES apartcba.cash_accounts(id) ON DELETE SET NULL,
  supplier_id uuid REFERENCES apartcba.admin_suppliers(id) ON DELETE SET NULL,
  member_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  role_label text CHECK (role_label IS NULL OR length(role_label) <= 60),
  aguinaldo boolean NOT NULL DEFAULT false,
  -- Palabras que delatan el pago en Caja («oficina», «wifi», «Nico»).
  match_words text CHECK (match_words IS NULL OR length(match_words) <= 200),
  starts_on date NOT NULL CHECK (extract(day FROM starts_on) = 1),
  ends_on date CHECK (ends_on IS NULL OR (extract(day FROM ends_on) = 1 AND ends_on >= starts_on)),
  active boolean NOT NULL DEFAULT true,
  notes text CHECK (notes IS NULL OR length(notes) <= 500),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (pay_mode <> 'por_hora' OR hourly_rate IS NOT NULL),
  CHECK (pay_mode = 'por_hora' OR amount IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_admin_recurring_org ON apartcba.admin_recurring (organization_id, kind, active);

COMMENT ON TABLE apartcba.admin_recurring IS
  'Gastos fijos y sueldos (Finanzas). Lo pagado es un cash_movements; admin_recurring_payments dice de qué mes.';

-- Qué movimiento de Caja pagó qué mes. Un mes puede tener varios (quincenas,
-- adelantos); «omitido» = este mes no corresponde (sin movimiento). Borrar el
-- movimiento borra el vínculo: el mes vuelve a quedar por pagar solo.
CREATE TABLE IF NOT EXISTS apartcba.admin_recurring_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  recurring_id uuid NOT NULL REFERENCES apartcba.admin_recurring(id) ON DELETE CASCADE,
  period date NOT NULL CHECK (extract(day FROM period) = 1),
  kind text NOT NULL DEFAULT 'pago' CHECK (kind IN ('pago', 'adelanto', 'aguinaldo', 'extra', 'omitido')),
  movement_id uuid REFERENCES apartcba.cash_movements(id) ON DELETE CASCADE,
  hours numeric(8, 2) CHECK (hours IS NULL OR hours > 0),
  note text CHECK (note IS NULL OR length(note) <= 300),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'omitido') = (movement_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_recurring_payments_movement_key
  ON apartcba.admin_recurring_payments (movement_id) WHERE movement_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS admin_recurring_payments_skip_key
  ON apartcba.admin_recurring_payments (recurring_id, period) WHERE kind = 'omitido';
CREATE INDEX IF NOT EXISTS idx_admin_recurring_payments_period
  ON apartcba.admin_recurring_payments (organization_id, period);

-- ─── 4. Quién ve Finanzas ───────────────────────────────────────────────────
-- Por persona, no por rol: en Apart cinco personas son «admin» y Finanzas la
-- ven tres. Una organización sin nadie anotado la ve sólo el rol admin (para
-- poder empezar); con al menos una persona, sólo las anotadas. Las personas
-- se anotan con una escritura aparte (no van en la migración).
CREATE TABLE IF NOT EXISTS apartcba.admin_finance_members (
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);

-- ─── 5. updated_at ───────────────────────────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['admin_movement_labels', 'admin_recurring'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_set_updated_at ON apartcba.%I', t);
    EXECUTE format(
      'CREATE TRIGGER trg_set_updated_at BEFORE UPDATE ON apartcba.%I FOR EACH ROW EXECUTE FUNCTION apartcba.tg_set_updated_at()',
      t
    );
  END LOOP;
END $$;

-- ─── 6. Sólo el servidor: RLS sin políticas, sin permisos para el navegador ─
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['admin_movement_labels', 'admin_recurring', 'admin_recurring_payments', 'admin_finance_members'] LOOP
    EXECUTE format('ALTER TABLE apartcba.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE apartcba.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE apartcba.%I TO service_role', t);
  END LOOP;
END $$;
