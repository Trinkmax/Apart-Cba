-- ════════════════════════════════════════════════════════════════════════════
-- 087 — Notas en Liquidaciones (04/12/2026).
--
-- Pedido de Apart CBA: «poner al costado del nombre algún escrito… marcar que no
-- corresponde pagar, o que falta cargarle algún gasto o algún servicio, para no
-- tener que estar entrando a la liquidación a ver». Una nota por liquidación, que
-- se escribe desde la lista.
--
-- Es una tabla y no una columna de owner_settlements, a propósito:
--  • es sólo para el equipo. La política de owner_settlements deja leer a
--    cualquier miembro de la organización, y el propietario con usuario
--    (owner_view) es un miembro: leería «no corresponde pagar» sobre él;
--  • los `select *` de liquidaciones no la arrastran sin querer;
--  • escribirla no toca el documento: ni su última edición, ni su historial de
--    deshacer, ni lo que «Revertir mes» considera trabajado a mano.
--
-- Regenerar conserva la fila de la liquidación, así que conserva la nota.
-- Eliminar la liquidación se la lleva. Quién la escribió o la borró queda en
-- settlement_audit (action = 'note').
--
-- Todo ADITIVO.
-- ════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS apartcba.settlement_notes (
  settlement_id uuid PRIMARY KEY REFERENCES apartcba.owner_settlements(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES apartcba.organizations(id) ON DELETE CASCADE,
  -- Espejo de SETTLEMENT_NOTE_MAX (src/lib/settlements/notes.ts).
  body text NOT NULL CHECK (length(btrim(body)) > 0 AND length(body) <= 500),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by_name text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_settlement_notes_org
  ON apartcba.settlement_notes (organization_id, updated_at DESC);

COMMENT ON TABLE apartcba.settlement_notes IS
  'Nota interna de una liquidación (una por liquidación). Sólo la lee el equipo, por el servidor: nunca el propietario.';

-- Sólo desde el servidor: RLS sin políticas y sin permisos para el navegador.
ALTER TABLE apartcba.settlement_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE apartcba.settlement_notes FROM anon, authenticated;
GRANT ALL ON TABLE apartcba.settlement_notes TO service_role;
