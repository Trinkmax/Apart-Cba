-- ════════════════════════════════════════════════════════════════════════════
-- 086 — La nota para limpieza (02/12/2026).
--
-- Pedido de Viaggiato, para todas las organizaciones: dejarle escrito a quien
-- limpia el contacto del huésped, para cuántos tiene que quedar listo el depto y
-- qué pasa con las llaves (las recibe, las coordinamos, dónde quedan).
--
-- Lo venían escribiendo en `notes` («Dejar equipado para 4 ! estadia de 2
-- noches», «Recibir llaves a las 12hrs», «Se retira a las 7 - Llaves dentro»),
-- y la pantalla del celular de quien limpia no mostraba ese campo en ningún lado.
--
-- Vive en la limpieza y no en la reserva porque habla del hueco ENTRE dos
-- estadías: las llaves son de quien sale y el «para cuántos» es de quien entra.
-- Quién sale y quién entra no se guarda: se calcula al leer
-- (src/lib/cleaning/brief.ts), así una reserva que se mueve no deja la nota vieja.
--
-- Todo ADITIVO: `notes` sigue siendo el texto libre de siempre.
-- ════════════════════════════════════════════════════════════════════════════

ALTER TABLE apartcba.cleaning_tasks
  ADD COLUMN IF NOT EXISTS prep_guests smallint,
  ADD COLUMN IF NOT EXISTS keys_pickup text,
  ADD COLUMN IF NOT EXISTS keys_pickup_detail text,
  ADD COLUMN IF NOT EXISTS keys_dropoff text,
  ADD COLUMN IF NOT EXISTS contact_booking_id uuid REFERENCES apartcba.bookings(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS contact_name text,
  ADD COLUMN IF NOT EXISTS contact_phone text,
  ADD COLUMN IF NOT EXISTS brief_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS brief_updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS brief_seen_at timestamptz,
  ADD COLUMN IF NOT EXISTS brief_seen_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE apartcba.cleaning_tasks
  DROP CONSTRAINT IF EXISTS cleaning_tasks_prep_guests_check,
  DROP CONSTRAINT IF EXISTS cleaning_tasks_keys_pickup_check;
ALTER TABLE apartcba.cleaning_tasks
  ADD CONSTRAINT cleaning_tasks_prep_guests_check
    CHECK (prep_guests IS NULL OR prep_guests BETWEEN 1 AND 40),
  ADD CONSTRAINT cleaning_tasks_keys_pickup_check
    CHECK (keys_pickup IS NULL OR keys_pickup IN ('recibe', 'dejan', 'coordinamos'));

COMMENT ON COLUMN apartcba.cleaning_tasks.prep_guests IS
  'Para cuántas personas dejarlo listo. NULL = lo que diga la reserva que entra. Si está, booking_in_id dice para qué reserva se cargó.';
COMMENT ON COLUMN apartcba.cleaning_tasks.keys_pickup IS
  'Cómo se hace de las llaves quien limpia: recibe = se las da el huésped; dejan = quedan en un lugar; coordinamos = le avisa la administración.';
COMMENT ON COLUMN apartcba.cleaning_tasks.keys_dropoff IS
  'Dónde deja las llaves quien limpia al terminar.';
COMMENT ON COLUMN apartcba.cleaning_tasks.contact_booking_id IS
  'De qué reserva se le pasa el contacto a quien limpia. El teléfono se lee de la ficha del huésped; contact_phone es para cuando la ficha no lo tiene.';
COMMENT ON COLUMN apartcba.cleaning_tasks.brief_seen_at IS
  'Cuándo la vio en pantalla la persona asignada (brief_seen_by). Vale sólo si es posterior a brief_updated_at y sigue asignada a esa persona.';

-- «La última vez en este depto»: qué se hizo con las llaves.
CREATE INDEX IF NOT EXISTS idx_cleaning_tasks_unit_keys
  ON apartcba.cleaning_tasks (unit_id, scheduled_for DESC)
  WHERE keys_pickup IS NOT NULL OR keys_dropoff IS NOT NULL;
