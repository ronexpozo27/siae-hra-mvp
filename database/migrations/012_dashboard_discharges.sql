CREATE TABLE siae_hra.daily_discharges (
  day date PRIMARY KEY,
  total integer NOT NULL CHECK (total > 0)
);

CREATE FUNCTION siae_hra.count_patient_discharge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO siae_hra.daily_discharges (day, total)
  VALUES ((clock_timestamp() AT TIME ZONE 'America/Lima')::date, 1)
  ON CONFLICT (day) DO UPDATE SET total = daily_discharges.total + 1;
  RETURN NEW;
END;
$$;

CREATE TRIGGER count_patient_discharge
AFTER UPDATE OF condition ON siae_hra.patients
FOR EACH ROW
WHEN (OLD.condition IS DISTINCT FROM NEW.condition AND NEW.condition = 'En alta'
  AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NULL)
EXECUTE FUNCTION siae_hra.count_patient_discharge();

CREATE INDEX patients_created_at_idx ON siae_hra.patients (created_at);
