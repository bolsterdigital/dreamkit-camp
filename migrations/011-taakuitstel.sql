ALTER TABLE taken ADD COLUMN vraag_aan_eigenaar INTEGER NOT NULL DEFAULT 0
  CHECK (vraag_aan_eigenaar IN (0, 1));

ALTER TABLE taken ADD COLUMN revisie INTEGER NOT NULL DEFAULT 1;

CREATE TABLE taakuitstel (
  taak_id TEXT PRIMARY KEY REFERENCES taken (id),
  gebeurtenis_id INTEGER NOT NULL REFERENCES gebeurtenissen (id),
  deadline TEXT NOT NULL,
  tekst TEXT NOT NULL
);
