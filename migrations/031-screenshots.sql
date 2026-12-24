CREATE TABLE pagina_bijlagen_nieuw (
  id INTEGER PRIMARY KEY,
  pagina_id TEXT NOT NULL REFERENCES paginas(id) ON DELETE CASCADE,
  naam TEXT NOT NULL,
  pdf BLOB NOT NULL,
  type TEXT NOT NULL DEFAULT 'application/pdf'
    CHECK (type IN ('application/pdf', 'video/mp4', 'image/webp', 'image/jpeg', 'image/png')),
  UNIQUE (pagina_id, naam)
) STRICT;

INSERT INTO pagina_bijlagen_nieuw (id, pagina_id, naam, pdf, type)
SELECT id, pagina_id, naam, pdf, type FROM pagina_bijlagen;

DROP TABLE pagina_bijlagen;
ALTER TABLE pagina_bijlagen_nieuw RENAME TO pagina_bijlagen;
