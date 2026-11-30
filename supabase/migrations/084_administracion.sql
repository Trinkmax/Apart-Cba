-- ════════════════════════════════════════════════════════════════════════════
-- 084 — Administración (módulo por organización, nov-2026).
--
-- Pedido del dueño (30/11/2026): cargar TODOS los gastos reales del negocio,
-- con sus comprobantes (facturas, tickets, boletas), saber de quién es cada
-- cuenta (los socios y la S.A.S.), controlar la facturación contra ARCA y
-- conciliar contra Mercado Pago lo que dice el sistema con lo que pasó de
-- verdad en las cuentas.
--
-- Todo es ADITIVO: tablas nuevas `admin_*`, columnas nulas en cash_accounts /
-- cash_movements y un flag por organización (apagado por defecto). Caja sigue
-- siendo el libro de la plata: un gasto confirmado es un `cash_movements` de
-- salida; el módulo lo enriquece (categoría fina, proveedor, comprobante) y lo
-- cruza con el extracto de la cuenta.
--
-- Seguridad: como el resto del esquema, se escribe con service_role desde las
-- server actions (el borde real es `src/lib/admin/server/access.ts`). Las
-- tablas nuevas tienen RLS prendido SIN políticas y sin permisos para anon /
-- authenticated: desde el navegador no se ven. Los secretos (clave privada de
-- ARCA, tokens de Mercado Pago, tickets del WSAA) viven en Vault; acá sólo el id.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 0. El módulo ────────────────────────────────────────────────────────────
ALTER TABLE apartcba.organizations
  ADD COLUMN IF NOT EXISTS admin_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN apartcba.organizations.admin_enabled IS
  'Módulo Administración (gastos, comprobantes, ARCA, Mercado Pago, conciliación). Lo prende el superadmin.';

-- ─── 1. Titulares: la sociedad y las personas que manejan plata ─────────────
CREATE TABLE IF NOT EXISTS apartcba.admin_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('sociedad', 'persona')),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  legal_name text CHECK (legal_name IS NULL OR length(legal_name) <= 160),
  cuit text CHECK (cuit IS NULL OR cuit ~ '^[0-9]{11}$'),
  tax_condition text CHECK (
    tax_condition IS NULL
    OR tax_condition IN ('responsable_inscripto', 'monotributo', 'exento', 'no_alcanzado')
  ),
  color text,
  is_primary boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  notes text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_entities_org_cuit_key
  ON apartcba.admin_entities (organization_id, cuit) WHERE cuit IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS admin_entities_one_primary
  ON apartcba.admin_entities (organization_id) WHERE is_primary;
CREATE INDEX IF NOT EXISTS idx_admin_entities_org ON apartcba.admin_entities (organization_id);

COMMENT ON TABLE apartcba.admin_entities IS
  'Titulares de las cuentas: la sociedad (S.A.S.) y cada persona. Cada cuenta de Caja apunta a uno.';

-- De quién es cada cuenta de Caja (nulo = sin asignar).
ALTER TABLE apartcba.cash_accounts
  ADD COLUMN IF NOT EXISTS entity_id uuid REFERENCES apartcba.admin_entities(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_cash_accounts_entity
  ON apartcba.cash_accounts (entity_id) WHERE entity_id IS NOT NULL;

-- ─── 2. Categorías de gasto (finas; cada una cae en una categoría de Caja) ──
CREATE TABLE IF NOT EXISTS apartcba.admin_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  group_key text NOT NULL CHECK (
    group_key IN ('operacion', 'servicios', 'personal', 'impuestos', 'comercial', 'administracion', 'financieros', 'otros')
  ),
  cash_category text NOT NULL CHECK (
    cash_category IN ('maintenance', 'cleaning', 'salary', 'utilities', 'tax', 'supplies', 'commission', 'other')
  ),
  icon text,
  color text,
  keywords text,
  active boolean NOT NULL DEFAULT true,
  display_order smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_categories_org_name_key
  ON apartcba.admin_categories (organization_id, lower(name));

-- ─── 3. Proveedores ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS apartcba.admin_suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  cuit text CHECK (cuit IS NULL OR cuit ~ '^[0-9]{11}$'),
  tax_condition text,
  default_category_id uuid REFERENCES apartcba.admin_categories(id) ON DELETE SET NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_suppliers_org_cuit_key
  ON apartcba.admin_suppliers (organization_id, cuit) WHERE cuit IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_suppliers_org_name
  ON apartcba.admin_suppliers (organization_id, lower(name));

-- Un gasto de Caja con su categoría fina y su proveedor.
ALTER TABLE apartcba.cash_movements
  ADD COLUMN IF NOT EXISTS admin_category_id uuid REFERENCES apartcba.admin_categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES apartcba.admin_suppliers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_movements_admin_category
  ON apartcba.cash_movements (admin_category_id) WHERE admin_category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_movements_supplier
  ON apartcba.cash_movements (supplier_id) WHERE supplier_id IS NOT NULL;

-- ─── 4. Comprobantes (recibidos = gastos; emitidos = facturación) ───────────
CREATE TABLE IF NOT EXISTS apartcba.admin_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  direction text NOT NULL DEFAULT 'recibido' CHECK (direction IN ('recibido', 'emitido')),
  status text NOT NULL DEFAULT 'procesando' CHECK (status IN ('procesando', 'revisar', 'confirmado', 'descartado')),
  source text NOT NULL CHECK (source IN ('archivo', 'camara', 'qr', 'manual', 'tex', 'arca_ws', 'arca_csv')),
  entity_id uuid REFERENCES apartcba.admin_entities(id) ON DELETE SET NULL,
  supplier_id uuid REFERENCES apartcba.admin_suppliers(id) ON DELETE SET NULL,
  category_id uuid REFERENCES apartcba.admin_categories(id) ON DELETE SET NULL,
  doc_kind text CHECK (doc_kind IN ('factura', 'nota_credito', 'nota_debito', 'recibo', 'ticket', 'boleta_servicio', 'otro')),
  letter text CHECK (letter IN ('A', 'B', 'C', 'E', 'M')),
  cbte_tipo smallint CHECK (cbte_tipo IS NULL OR cbte_tipo > 0),
  point_of_sale integer CHECK (point_of_sale IS NULL OR point_of_sale BETWEEN 0 AND 99999),
  number bigint CHECK (number IS NULL OR number >= 0),
  issue_date date,
  due_date date,
  service_from date,
  service_to date,
  issuer_cuit text CHECK (issuer_cuit IS NULL OR issuer_cuit ~ '^[0-9]{11}$'),
  issuer_name text,
  receiver_doc_type smallint,
  receiver_doc text,
  receiver_name text,
  currency text NOT NULL DEFAULT 'ARS' REFERENCES apartcba.currencies(code),
  exchange_rate numeric(20, 6),
  net_amount numeric(14, 2),
  untaxed_amount numeric(14, 2),
  exempt_amount numeric(14, 2),
  vat_amount numeric(14, 2),
  other_taxes_amount numeric(14, 2),
  total_amount numeric(14, 2),
  vat_breakdown jsonb NOT NULL DEFAULT '[]'::jsonb,
  cae text CHECK (cae IS NULL OR cae ~ '^[0-9]{14}$'),
  cae_due_date date,
  auth_mode text CHECK (auth_mode IN ('CAE', 'CAEA', 'CAI')),
  qr_data jsonb,
  arca_status text NOT NULL DEFAULT 'sin_verificar' CHECK (
    arca_status IN ('sin_verificar', 'valido', 'observado', 'invalido', 'error', 'no_aplica')
  ),
  arca_checked_at timestamptz,
  arca_message text,
  file_path text,
  file_name text,
  file_mime text,
  file_size integer,
  file_sha256 text,
  extraction jsonb,
  extraction_error text,
  extracted_at timestamptz,
  ai_cost_usd numeric(10, 6) NOT NULL DEFAULT 0,
  description text,
  notes text,
  unit_id uuid REFERENCES apartcba.units(id) ON DELETE SET NULL,
  billable_to text NOT NULL DEFAULT 'apartcba' CHECK (billable_to IN ('apartcba', 'owner')),
  movement_id uuid REFERENCES apartcba.cash_movements(id) ON DELETE SET NULL,
  booking_id uuid REFERENCES apartcba.bookings(id) ON DELETE SET NULL,
  duplicate_of uuid REFERENCES apartcba.admin_documents(id) ON DELETE SET NULL,
  created_by uuid REFERENCES auth.users(id),
  confirmed_by uuid REFERENCES auth.users(id),
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- El mismo archivo dos veces es el mismo comprobante.
CREATE UNIQUE INDEX IF NOT EXISTS admin_documents_file_key
  ON apartcba.admin_documents (organization_id, file_sha256)
  WHERE file_sha256 IS NOT NULL AND status <> 'descartado';
-- La misma factura (emisor + tipo + punto de venta + número) existe una sola vez.
CREATE UNIQUE INDEX IF NOT EXISTS admin_documents_cbte_key
  ON apartcba.admin_documents (organization_id, direction, issuer_cuit, cbte_tipo, point_of_sale, number)
  WHERE issuer_cuit IS NOT NULL AND cbte_tipo IS NOT NULL AND point_of_sale IS NOT NULL
    AND number IS NOT NULL AND status <> 'descartado';
CREATE INDEX IF NOT EXISTS idx_admin_documents_org_status
  ON apartcba.admin_documents (organization_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_documents_org_date
  ON apartcba.admin_documents (organization_id, direction, issue_date DESC);
CREATE INDEX IF NOT EXISTS idx_admin_documents_movement
  ON apartcba.admin_documents (movement_id) WHERE movement_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_documents_supplier
  ON apartcba.admin_documents (supplier_id) WHERE supplier_id IS NOT NULL;

-- ─── 5. Mercado Pago: cuentas conectadas por OAuth ───────────────────────────
CREATE TABLE IF NOT EXISTS apartcba.admin_mp_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  account_id uuid REFERENCES apartcba.cash_accounts(id) ON DELETE SET NULL,
  mp_user_id bigint NOT NULL,
  nickname text,
  email text,
  full_name text,
  site_id text,
  access_token_secret_id uuid,
  refresh_token_secret_id uuid,
  token_expires_at timestamptz,
  scope text,
  live_mode boolean,
  status text NOT NULL DEFAULT 'activa' CHECK (status IN ('activa', 'reconectar', 'error', 'desconectada')),
  sync_from timestamptz,
  synced_until timestamptz,
  last_sync_at timestamptz,
  last_sync_error text,
  last_sync_summary jsonb,
  report_requested_at timestamptz,
  report_begin timestamptz,
  report_end timestamptz,
  reported_balance numeric(14, 2),
  reported_balance_at timestamptz,
  connected_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_mp_connections_org_user_key
  ON apartcba.admin_mp_connections (organization_id, mp_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS admin_mp_connections_account_key
  ON apartcba.admin_mp_connections (account_id) WHERE account_id IS NOT NULL;

-- Estado del ida y vuelta OAuth (un uso, 15 minutos). `code_verifier` = PKCE.
CREATE TABLE IF NOT EXISTS apartcba.admin_oauth_states (
  state text PRIMARY KEY CHECK (length(state) >= 32),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'mercadopago' CHECK (provider IN ('mercadopago')),
  code_verifier text NOT NULL,
  account_id uuid REFERENCES apartcba.cash_accounts(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ─── 6. Extractos: lo que pasó en la cuenta según el banco / Mercado Pago ───
CREATE TABLE IF NOT EXISTS apartcba.admin_statement_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES apartcba.cash_accounts(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES apartcba.admin_mp_connections(id) ON DELETE SET NULL,
  source text NOT NULL CHECK (source IN ('mp_api', 'mp_reporte', 'archivo')),
  external_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  gross_amount numeric(14, 2),
  fee_amount numeric(14, 2),
  tax_amount numeric(14, 2),
  currency text NOT NULL REFERENCES apartcba.currencies(code),
  kind text NOT NULL DEFAULT 'otro' CHECK (
    kind IN ('cobro', 'pago', 'transferencia', 'retiro', 'devolucion', 'impuesto', 'comision', 'rendimiento', 'otro')
  ),
  description text,
  counterparty text,
  payment_method text,
  reference text,
  status text,
  balance_after numeric(14, 2),
  raw jsonb,
  match_status text NOT NULL DEFAULT 'pendiente' CHECK (match_status IN ('pendiente', 'conciliado', 'ignorado')),
  movement_id uuid REFERENCES apartcba.cash_movements(id) ON DELETE SET NULL,
  match_kind text CHECK (match_kind IN ('auto', 'manual', 'creado')),
  matched_by uuid REFERENCES auth.users(id),
  matched_at timestamptz,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_statement_lines_ext_key
  ON apartcba.admin_statement_lines (account_id, external_id);
-- Un movimiento de Caja se concilia contra una sola línea del extracto.
CREATE UNIQUE INDEX IF NOT EXISTS admin_statement_lines_movement_key
  ON apartcba.admin_statement_lines (movement_id) WHERE movement_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_lines_account_date
  ON apartcba.admin_statement_lines (account_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_lines_pending
  ON apartcba.admin_statement_lines (organization_id, account_id) WHERE match_status = 'pendiente';

-- Si se borra el movimiento conciliado, la línea vuelve a quedar pendiente
-- (el ON DELETE SET NULL de la FK dispara este UPDATE).
CREATE OR REPLACE FUNCTION apartcba.tg_admin_lines_unmatch_on_null()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'apartcba', 'public'
AS $$
BEGIN
  IF NEW.movement_id IS NULL AND OLD.movement_id IS NOT NULL AND NEW.match_status = 'conciliado' THEN
    NEW.match_status := 'pendiente';
    NEW.match_kind := NULL;
    NEW.matched_by := NULL;
    NEW.matched_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_lines_unmatch_on_null ON apartcba.admin_statement_lines;
CREATE TRIGGER trg_admin_lines_unmatch_on_null
  BEFORE UPDATE ON apartcba.admin_statement_lines
  FOR EACH ROW EXECUTE FUNCTION apartcba.tg_admin_lines_unmatch_on_null();

-- ─── 7. ARCA: certificado por titular, tickets del WSAA y puntos de venta ───
CREATE TABLE IF NOT EXISTS apartcba.admin_arca_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL REFERENCES apartcba.admin_entities(id) ON DELETE CASCADE,
  environment text NOT NULL DEFAULT 'produccion' CHECK (environment IN ('produccion', 'homologacion')),
  cuit text NOT NULL CHECK (cuit ~ '^[0-9]{11}$'),
  alias text NOT NULL CHECK (alias ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$'),
  private_key_secret_id uuid,
  csr_pem text,
  certificate_pem text,
  certificate_not_after timestamptz,
  certificate_subject text,
  status text NOT NULL DEFAULT 'esperando_certificado' CHECK (
    status IN ('esperando_certificado', 'lista', 'error', 'vencida')
  ),
  services jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_error text,
  last_check_at timestamptz,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_arca_credentials_entity_env_key
  ON apartcba.admin_arca_credentials (entity_id, environment);

-- El WSAA da un ticket de 12 h por servicio y NO da otro mientras ése siga
-- vigente: hay que guardarlo y reusarlo. token+sign en Vault.
CREATE TABLE IF NOT EXISTS apartcba.admin_arca_tickets (
  credential_id uuid NOT NULL REFERENCES apartcba.admin_arca_credentials(id) ON DELETE CASCADE,
  service text NOT NULL CHECK (service IN ('wsfe', 'wscdc')),
  secret_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (credential_id, service)
);

CREATE TABLE IF NOT EXISTS apartcba.admin_arca_points_of_sale (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL REFERENCES apartcba.admin_entities(id) ON DELETE CASCADE,
  number integer NOT NULL CHECK (number BETWEEN 1 AND 99999),
  emission_type text,
  blocked boolean NOT NULL DEFAULT false,
  dropped_on date,
  label text,
  sync_enabled boolean NOT NULL DEFAULT true,
  -- Por tipo de comprobante: {"11": {"hi": 1234, "lo": 1100, "done": true}}.
  sync_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_sync_at timestamptz,
  last_sync_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_id, number)
);

-- ─── 8. Importaciones de archivos (Mis Comprobantes, extractos) ─────────────
CREATE TABLE IF NOT EXISTS apartcba.admin_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('arca_emitidos', 'arca_recibidos', 'mp_liberaciones', 'extracto')),
  entity_id uuid REFERENCES apartcba.admin_entities(id) ON DELETE SET NULL,
  account_id uuid REFERENCES apartcba.cash_accounts(id) ON DELETE SET NULL,
  file_name text,
  period_from date,
  period_to date,
  rows_total integer NOT NULL DEFAULT 0,
  rows_new integer NOT NULL DEFAULT 0,
  rows_existing integer NOT NULL DEFAULT 0,
  rows_skipped integer NOT NULL DEFAULT 0,
  summary jsonb,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_admin_imports_org ON apartcba.admin_imports (organization_id, created_at DESC);

-- ─── 9. updated_at ───────────────────────────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'admin_entities', 'admin_suppliers', 'admin_documents', 'admin_mp_connections',
    'admin_statement_lines', 'admin_arca_credentials', 'admin_arca_points_of_sale'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_set_updated_at ON apartcba.%I', t);
    EXECUTE format(
      'CREATE TRIGGER trg_set_updated_at BEFORE UPDATE ON apartcba.%I FOR EACH ROW EXECUTE FUNCTION apartcba.tg_set_updated_at()',
      t
    );
  END LOOP;
END $$;

-- ─── 10. Sólo el servidor: RLS sin políticas, sin permisos para el navegador ─
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'admin_entities', 'admin_categories', 'admin_suppliers', 'admin_documents',
    'admin_mp_connections', 'admin_oauth_states', 'admin_statement_lines',
    'admin_arca_credentials', 'admin_arca_tickets', 'admin_arca_points_of_sale', 'admin_imports'
  ] LOOP
    EXECUTE format('ALTER TABLE apartcba.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE apartcba.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE apartcba.%I TO service_role', t);
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION apartcba.tg_admin_lines_unmatch_on_null() FROM PUBLIC, anon, authenticated;

-- ─── 11. Bucket privado de comprobantes ──────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'admin-docs',
  'admin-docs',
  false,
  15728640,
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
)
ON CONFLICT (id) DO NOTHING;
