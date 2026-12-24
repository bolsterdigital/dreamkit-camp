ALTER TABLE projecten ADD COLUMN register_ref TEXT;
ALTER TABLE gebeurtenissen ADD COLUMN oorsprong TEXT;

CREATE TABLE dash_machtigingen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  persoon_id INTEGER NOT NULL REFERENCES personen(id),
  subject TEXT NOT NULL,
  client TEXT NOT NULL CHECK (client = 'dash'),
  aangemaakt TEXT NOT NULL,
  code_hash TEXT UNIQUE,
  code_tot TEXT NOT NULL,
  token_hash TEXT UNIQUE,
  gekoppeld TEXT,
  ingetrokken TEXT
);

CREATE TABLE dash_opdrachten (
  machtiging_id INTEGER NOT NULL REFERENCES dash_machtigingen(id),
  sleutel TEXT NOT NULL,
  aanvraag_hash TEXT NOT NULL,
  taak_id TEXT NOT NULL,
  PRIMARY KEY (machtiging_id, sleutel)
);

-- Patch and transitions already increment the revision. Changes to the
-- discussion and the open postponement request also invalidate a task view.
CREATE TRIGGER taak_revisie_geschiedenis AFTER INSERT ON gebeurtenissen
WHEN NEW.taak_id IS NOT NULL AND NEW.soort IN (
  'taak.reactie', 'taak.reactie_bewerkt', 'taak.reactie_ingetrokken',
  'taak.uitstel_gevraagd', 'taak.uitstel_overgenomen', 'taak.uitstel_beantwoord',
  'taak.uitstel_vervallen'
)
BEGIN
  UPDATE taken SET revisie = revisie + 1 WHERE id = NEW.taak_id;
END;

CREATE TRIGGER dash_machtigingen_subject AFTER UPDATE OF subject ON personen
WHEN OLD.subject IS NOT NEW.subject
BEGIN
  UPDATE dash_machtigingen SET ingetrokken = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    code_hash = NULL, token_hash = NULL
  WHERE persoon_id = NEW.id AND ingetrokken IS NULL;
END;
