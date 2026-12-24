CREATE TABLE taakvertalingen (
  taak TEXT NOT NULL REFERENCES taken(id) ON DELETE CASCADE,
  doel TEXT NOT NULL,
  revisie TEXT NOT NULL,
  bron TEXT,
  titel TEXT,
  beschrijving TEXT,
  status TEXT NOT NULL DEFAULT 'wacht',
  poging INTEGER NOT NULL DEFAULT 0,
  vanaf INTEGER NOT NULL DEFAULT 0,
  claim TEXT,
  PRIMARY KEY (taak, doel, revisie)
);
CREATE INDEX vertaalwerk ON taakvertalingen(status, vanaf);

CREATE TRIGGER taakvertaling_vervallen AFTER UPDATE OF titel, beschrijving ON taken
WHEN OLD.titel <> NEW.titel OR OLD.beschrijving <> NEW.beschrijving
BEGIN
  DELETE FROM taakvertalingen WHERE taak = NEW.id;
END;
