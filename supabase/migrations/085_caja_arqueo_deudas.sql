-- ════════════════════════════════════════════════════════════════════════════
-- 085 — Caja: punto de partida, arqueos y deudas (01/12/2026).
--
-- Pedido del dueño de Apart CBA: «no hay un registro real de los números».
-- Los saldos de Caja salían de un saldo inicial cargado en abril más todo lo
-- que se registró desde entonces, y mucho no se registró (pagos a propietarios
-- desde septiembre, gastos): había cuentas en negativo y totales que nadie
-- reconocía. Y se perdía plata por no anotar deudas (un propietario debía
-- $100.000 y nadie se acordó de cobrarlo).
--
-- 1. Punto de partida con fecha. `cash_accounts.opening_balance_at`: el saldo
--    inicial vale DESDE ese momento. Lo que pasó antes queda como historia y no
--    suma: si alguien carga después un pago viejo, el saldo de arranque (que
--    ya lo incluía, porque es lo que se veía en el banco) no se mueve. NULL =
--    como siempre (todos los movimientos suman).
-- 2. Arqueos (`cash_counts`): lo que se contó contra lo que decía el sistema.
--    La diferencia se ajusta con un movimiento `adjustment` (Resultados no lee
--    Caja: un ajuste no es ganancia ni gasto).
-- 3. Deudas cargadas a mano (`cash_debts`): quién nos debe y a quién le
--    debemos, por fuera de lo que el sistema ya sabe (liquidaciones, reservas).
--    Lo cobrado o pagado es un `cash_movements` con ref_type='debt': si se
--    borra el movimiento, la deuda vuelve a estar pendiente sola.
--
-- Todo ADITIVO. Mientras ninguna cuenta tenga `opening_balance_at`, los saldos
-- y los saldos corridos dan exactamente lo mismo que antes.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Punto de partida ─────────────────────────────────────────────────────
ALTER TABLE apartcba.cash_accounts
  ADD COLUMN IF NOT EXISTS opening_balance_at timestamptz;

COMMENT ON COLUMN apartcba.cash_accounts.opening_balance_at IS
  'Desde cuándo vale opening_balance. Lo anterior es historia y no suma al saldo. NULL = suma todo (cuentas viejas).';

-- ¿Este movimiento suma al saldo de una cuenta que arrancó en p_anchor?
-- Suma lo fechado desde el arranque. También lo que se CARGÓ después del
-- arranque con fecha de ese mismo día: las fechas sin hora caen al mediodía, y
-- un gasto de las 18 h cargado con «hoy» no puede quedar afuera por eso. Lo
-- cargado después con fecha de días anteriores es un olvido viejo: el saldo
-- de arranque ya lo incluía. Espejo en TS: `countsInBalance` (src/lib/cash/control.ts).
CREATE OR REPLACE FUNCTION apartcba.cash_movement_counts(p_occurred timestamptz, p_created timestamptz, p_anchor timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path TO ''
AS $$
  SELECT p_anchor IS NULL
      OR p_occurred >= p_anchor
      OR (p_created >= p_anchor AND p_occurred >= p_anchor - interval '24 hours');
$$;

CREATE OR REPLACE FUNCTION apartcba.get_account_balances(p_org_id uuid)
RETURNS TABLE(account_id uuid, balance numeric)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  select a.id,
         a.opening_balance
           + coalesce(sum(case when m.direction = 'in' then m.amount else -m.amount end)
               filter (where apartcba.cash_movement_counts(m.occurred_at, m.created_at, a.opening_balance_at)), 0)
  from apartcba.cash_accounts a
  left join apartcba.cash_movements m on m.account_id = a.id
  where a.organization_id = p_org_id
  group by a.id, a.opening_balance, a.opening_balance_at;
$function$;

-- Saldo corrido: sólo lo que suma; lo anterior al arranque no tiene saldo (NULL).
CREATE OR REPLACE VIEW apartcba.v_cash_movements_enriched
WITH (security_invoker = on) AS
 SELECT m.id,
    m.organization_id,
    m.account_id,
    m.direction,
    m.amount,
    m.currency,
    m.category,
    m.ref_type,
    m.ref_id,
    m.unit_id,
    m.owner_id,
    m.description,
    m.occurred_at,
    m.created_at,
    m.created_by,
    m.billable_to,
    a.name AS account_name,
    a.color AS account_color,
    a.type AS account_type,
    a.opening_balance AS account_opening_balance,
    CASE WHEN apartcba.cash_movement_counts(m.occurred_at, m.created_at, a.opening_balance_at) THEN
      a.opening_balance + sum(
        CASE WHEN apartcba.cash_movement_counts(m.occurred_at, m.created_at, a.opening_balance_at)
             THEN CASE WHEN m.direction = 'in' THEN m.amount ELSE - m.amount END
             ELSE 0 END)
        OVER (PARTITION BY m.account_id ORDER BY m.occurred_at, m.id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
    END AS running_balance
   FROM apartcba.cash_movements m
     JOIN apartcba.cash_accounts a ON a.id = m.account_id;

CREATE OR REPLACE VIEW apartcba.v_cash_movements_search
WITH (security_invoker = on) AS
 SELECT m.id,
    m.organization_id,
    m.account_id,
    m.direction,
    m.amount,
    m.currency,
    m.category,
    m.ref_type,
    m.ref_id,
    m.unit_id,
    m.owner_id,
    m.description,
    m.occurred_at,
    m.created_at,
    m.created_by,
    m.billable_to,
    a.name AS account_name,
    a.color AS account_color,
    a.type AS account_type,
    CASE WHEN apartcba.cash_movement_counts(m.occurred_at, m.created_at, a.opening_balance_at) THEN
      a.opening_balance + sum(
        CASE WHEN apartcba.cash_movement_counts(m.occurred_at, m.created_at, a.opening_balance_at)
             THEN CASE WHEN m.direction = 'in' THEN m.amount ELSE - m.amount END
             ELSE 0 END)
        OVER (PARTITION BY m.organization_id, m.account_id ORDER BY m.occurred_at, m.id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
    END AS running_balance,
    u.code AS unit_code,
    u.name AS unit_name,
    ow.full_name AS owner_name,
        CASE
            WHEN g.full_name IS NOT NULL THEN 'huesped'::text
            WHEN rt.tenant_name IS NOT NULL THEN 'inquilino'::text
            WHEN ow.full_name IS NOT NULL THEN 'propietario'::text
            ELSE NULL::text
        END AS party_kind,
    COALESCE(g.full_name, rt.tenant_name, ow.full_name) AS party_name,
    COALESCE(u.code, sp.unit_codes, rt.property_label) AS place_label,
    apartcba.search_fold(concat_ws(' '::text, m.description, u.code, u.name, ow.full_name, g.full_name, sp.unit_labels, rt.tenant_name, rt.payer_name, rt.property_label, rt.property_code, tk.title)) AS search_text
   FROM apartcba.cash_movements m
     JOIN apartcba.cash_accounts a ON a.id = m.account_id
     LEFT JOIN apartcba.units u ON u.id = m.unit_id
     LEFT JOIN apartcba.owners ow ON ow.id = m.owner_id
     LEFT JOIN apartcba.booking_payment_schedule ps ON m.ref_type = 'payment_schedule'::text AND ps.id = m.ref_id
     LEFT JOIN apartcba.bookings b ON b.id =
        CASE m.ref_type
            WHEN 'booking'::text THEN m.ref_id
            WHEN 'payment_schedule'::text THEN ps.booking_id
            ELSE NULL::uuid
        END AND b.organization_id = m.organization_id
     LEFT JOIN apartcba.guests g ON g.id = b.guest_id
     LEFT JOIN LATERAL ( SELECT string_agg(DISTINCT lu.code, ', '::text) AS unit_codes,
            string_agg(DISTINCT concat_ws(' '::text, lu.code, lu.name), ' '::text) AS unit_labels
           FROM apartcba.settlement_lines sl
             JOIN apartcba.units lu ON lu.id = sl.unit_id
          WHERE m.ref_type = 'settlement_payment'::text AND sl.settlement_id = m.ref_id) sp ON true
     LEFT JOIN apartcba.rental_payments rp ON m.ref_type = 'rental_payment'::text AND rp.id = m.ref_id
     LEFT JOIN apartcba.rental_expenses re ON m.ref_type = 'rental_expense'::text AND re.id = m.ref_id
     LEFT JOIN LATERAL ( SELECT COALESCE(NULLIF(btrim(rp.payer_name), ''::text), tenant.full_name) AS tenant_name,
            NULLIF(btrim(rp.payer_name), ''::text) AS payer_name,
            NULLIF(concat_ws(' '::text, pr.street, pr.street_number, NULLIF(concat_ws(''::text,
                CASE
                    WHEN pr.floor IS NOT NULL AND pr.floor <> ''::text THEN pr.floor || '°'::text
                    ELSE NULL::text
                END, pr.apartment), ''::text)), ''::text) AS property_label,
            pr.code AS property_code
           FROM apartcba.rental_contracts c
             JOIN apartcba.rental_properties pr ON pr.id = c.property_id
             LEFT JOIN LATERAL ( SELECT p.full_name
                   FROM apartcba.rental_contract_parties cp
                     JOIN apartcba.rental_people p ON p.id = cp.person_id
                  WHERE cp.contract_id = c.id AND cp.role = 'inquilino'::text
                  ORDER BY cp.is_primary DESC, cp.sort_order
                 LIMIT 1) tenant ON true
          WHERE m.ref_type ~~ 'rental\_%'::text AND c.organization_id = m.organization_id AND c.id =
                CASE
                    WHEN m.ref_type = 'rental_payment'::text THEN rp.contract_id
                    WHEN m.ref_type = ANY (ARRAY['rental_deposit_return'::text, 'rental_deposit_received'::text]) THEN m.ref_id
                    WHEN m.ref_type = 'rental_expense'::text THEN re.contract_id
                    ELSE NULL::uuid
                END
         LIMIT 1) rt ON true
     LEFT JOIN apartcba.maintenance_tickets tk ON m.ref_type = 'ticket'::text AND tk.id = m.ref_id;

-- ─── 2. Arqueos ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS apartcba.cash_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES apartcba.cash_accounts(id) ON DELETE CASCADE,
  -- 'inicio' = el punto de partida (fija opening_balance/opening_balance_at); 'arqueo' = un control.
  kind text NOT NULL DEFAULT 'arqueo' CHECK (kind IN ('inicio', 'arqueo')),
  counted_at timestamptz NOT NULL DEFAULT now(),
  currency text NOT NULL,
  -- Lo que decía el sistema en ese momento (para 'inicio', el saldo viejo que se reemplazó).
  system_balance numeric(16,2) NOT NULL,
  counted_balance numeric(16,2) NOT NULL,
  difference numeric(16,2) GENERATED ALWAYS AS (counted_balance - system_balance) STORED,
  -- {"20000": 3, "10000": 12, …} cuando se contaron billetes.
  denominations jsonb,
  note text,
  adjustment_movement_id uuid REFERENCES apartcba.cash_movements(id) ON DELETE SET NULL,
  counted_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cash_counts_account ON apartcba.cash_counts (organization_id, account_id, counted_at DESC);

-- ─── 3. Deudas ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS apartcba.cash_debts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  -- 'cobrar' = nos deben; 'pagar' = debemos.
  direction text NOT NULL CHECK (direction IN ('cobrar', 'pagar')),
  party_kind text NOT NULL DEFAULT 'otro' CHECK (party_kind IN ('propietario', 'huesped', 'proveedor', 'socio', 'empleado', 'otro')),
  owner_id uuid REFERENCES apartcba.owners(id) ON DELETE SET NULL,
  booking_id uuid REFERENCES apartcba.bookings(id) ON DELETE SET NULL,
  party_name text NOT NULL CHECK (length(btrim(party_name)) > 0),
  amount numeric(16,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'ARS',
  description text,
  incurred_on date NOT NULL DEFAULT current_date,
  due_on date,
  cancelled_at timestamptz,
  cancelled_by uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cash_debts_open ON apartcba.cash_debts (organization_id, direction) WHERE cancelled_at IS NULL;
-- Lo cobrado/pagado de cada deuda se suma desde Caja.
CREATE INDEX IF NOT EXISTS idx_cash_movements_debt ON apartcba.cash_movements (ref_id) WHERE ref_type = 'debt';

-- ─── 4. Sólo desde el servidor ───────────────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cash_counts', 'cash_debts'] LOOP
    EXECUTE format('ALTER TABLE apartcba.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE apartcba.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE apartcba.%I TO service_role', t);
  END LOOP;
END $$;
