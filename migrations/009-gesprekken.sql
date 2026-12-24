ALTER TABLE reacties RENAME TO oude_reacties;

CREATE TABLE reacties (
  id INTEGER PRIMARY KEY,
  taak_id TEXT REFERENCES taken(id),
  pagina_id TEXT REFERENCES paginas(id),
  oorsprong TEXT,
  auteur TEXT NOT NULL,
  tekst TEXT NOT NULL,
  aangemaakt TEXT NOT NULL,
  bewerkt TEXT,
  ingetrokken TEXT,
  CHECK ((taak_id IS NULL) <> (pagina_id IS NULL))
);
INSERT INTO reacties(id, taak_id, auteur, tekst, aangemaakt)
SELECT id, taak_id, auteur, tekst, aangemaakt FROM oude_reacties;
DROP TABLE oude_reacties;
CREATE INDEX reacties_taak ON reacties(taak_id, id);
CREATE INDEX reacties_pagina ON reacties(pagina_id, id);

CREATE TABLE reactie_versies (
  id INTEGER PRIMARY KEY,
  reactie_id INTEGER NOT NULL REFERENCES reacties(id),
  tekst TEXT NOT NULL,
  vervangen TEXT NOT NULL
);
