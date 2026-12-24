-- One active working copy of a shared page per writer. Closed rows are publication receipts.
CREATE TABLE werkversies (
  id TEXT PRIMARY KEY,
  persoon_id INTEGER NOT NULL REFERENCES personen(id),
  project_id INTEGER NOT NULL REFERENCES projecten(id),
  bron TEXT REFERENCES paginas(id),
  basis TEXT,
  soort TEXT NOT NULL,
  titel TEXT NOT NULL,
  tekst TEXT NOT NULL,
  klaar_als TEXT NOT NULL,
  revisie INTEGER NOT NULL,
  laatste_verzoek TEXT NOT NULL,
  gedeeld_id TEXT REFERENCES paginas(id)
) STRICT;
CREATE UNIQUE INDEX werkversies_bron ON werkversies(persoon_id, bron) WHERE gedeeld_id IS NULL;
CREATE INDEX werkversies_auteur ON werkversies(persoon_id, project_id);
ALTER TABLE persoonlijke_concepten ADD COLUMN kladsleutel TEXT;
CREATE UNIQUE INDEX persoonlijke_kladsleutel ON persoonlijke_concepten(persoon_id, kladsleutel);
ALTER TABLE persoonlijke_concepten ADD COLUMN laatste_verzoek TEXT;
CREATE TABLE werkversie_historie (
  werk_id TEXT NOT NULL REFERENCES werkversies(id),
  revisie INTEGER NOT NULL,
  basis TEXT,
  soort TEXT NOT NULL,
  titel TEXT NOT NULL,
  tekst TEXT NOT NULL,
  klaar_als TEXT NOT NULL,
  PRIMARY KEY (werk_id, revisie)
) STRICT;
CREATE TABLE werkversie_bijlagen (
  id INTEGER PRIMARY KEY,
  werk_id TEXT NOT NULL REFERENCES werkversies(id),
  naam TEXT NOT NULL,
  pdf BLOB NOT NULL,
  type TEXT NOT NULL,
  gedeeld_bijlage INTEGER REFERENCES pagina_bijlagen(id) ON DELETE SET NULL,
  UNIQUE (werk_id, naam)
) STRICT;
