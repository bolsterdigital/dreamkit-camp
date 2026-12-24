-- Images under tasks and inside reactions. Page attachments keep their existing IDs and storage.
CREATE TABLE afbeeldingen (
  id INTEGER PRIMARY KEY,
  taak_id TEXT REFERENCES taken(id) ON DELETE CASCADE,
  reactie_id INTEGER REFERENCES reacties(id) ON DELETE CASCADE,
  naam TEXT NOT NULL,
  bestand BLOB NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('image/png', 'image/jpeg', 'image/webp')),
  CHECK ((taak_id IS NULL) <> (reactie_id IS NULL)),
  UNIQUE (taak_id, naam),
  UNIQUE (reactie_id)
) STRICT;
