-- Every change to a page's text keeps the text it replaced (SAM-7 deel C,
-- docs/plans/briefs/sam-7-paginas.md): an edit in the app is never a loss. One row per
-- change: the titel, tekst and klaar_als as they were before it, and who changed them when
-- (`actor` in the log's form, `tijd` ISO). Restoring is the owner's, via the CLI: it reads a
-- row and saves its text again, which keeps the text it replaces in turn.

CREATE TABLE pagina_versies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pagina_id TEXT NOT NULL REFERENCES paginas (id),
  titel TEXT NOT NULL,
  tekst TEXT NOT NULL,
  klaar_als TEXT NOT NULL,
  actor TEXT NOT NULL,
  tijd TEXT NOT NULL
);
CREATE INDEX pagina_versies_pagina ON pagina_versies (pagina_id, id);
