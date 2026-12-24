-- Personal drafts never enter project pages, events or their attachments.
CREATE TABLE persoonlijke_concepten (
  id TEXT PRIMARY KEY,
  persoon_id INTEGER NOT NULL REFERENCES personen(id),
  project_id INTEGER NOT NULL REFERENCES projecten(id),
  soort TEXT NOT NULL CHECK (soort IN ('notitie', 'idee')),
  titel TEXT NOT NULL,
  tekst TEXT NOT NULL,
  revisie INTEGER NOT NULL DEFAULT 1,
  gedeeld_id TEXT REFERENCES paginas(id)
) STRICT;
CREATE INDEX persoonlijke_concepten_auteur ON persoonlijke_concepten(persoon_id, project_id);
CREATE TABLE persoonlijke_versies (
  concept_id TEXT NOT NULL REFERENCES persoonlijke_concepten(id),
  revisie INTEGER NOT NULL,
  titel TEXT NOT NULL,
  tekst TEXT NOT NULL,
  soort TEXT NOT NULL,
  PRIMARY KEY (concept_id, revisie)
) STRICT;
CREATE TABLE persoonlijke_bijlagen (
  id INTEGER PRIMARY KEY,
  pagina_id TEXT NOT NULL REFERENCES persoonlijke_concepten(id),
  naam TEXT NOT NULL,
  pdf BLOB NOT NULL,
  type TEXT NOT NULL,
  UNIQUE (pagina_id, naam)
) STRICT;
