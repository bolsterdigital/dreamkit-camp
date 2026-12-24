CREATE TABLE pagina_bijlagen (
  id INTEGER PRIMARY KEY,
  pagina_id TEXT NOT NULL REFERENCES paginas(id) ON DELETE CASCADE,
  naam TEXT NOT NULL,
  pdf BLOB NOT NULL,
  UNIQUE (pagina_id, naam)
) STRICT;
