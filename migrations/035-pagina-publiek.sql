-- Existing pages keep their project audience, independent of historic notifications.
ALTER TABLE paginas ADD COLUMN deelmodus TEXT NOT NULL DEFAULT 'project'
  CHECK (deelmodus IN ('project', 'personen'));
ALTER TABLE paginas ADD COLUMN auteur_persoon INTEGER REFERENCES personen(id);
UPDATE paginas SET auteur_persoon = (
  SELECT id FROM personen WHERE paginas.auteur = 'persoon:' || id
);

CREATE UNIQUE INDEX paginas_id_project ON paginas(id, project_id);
CREATE TABLE pagina_lezers (
  pagina_id TEXT NOT NULL,
  project_id INTEGER NOT NULL,
  persoon_id INTEGER NOT NULL,
  PRIMARY KEY (pagina_id, persoon_id),
  FOREIGN KEY (pagina_id, project_id) REFERENCES paginas(id, project_id),
  FOREIGN KEY (persoon_id, project_id) REFERENCES lidmaatschappen(persoon_id, project_id) ON DELETE CASCADE
) STRICT;

-- A closed private revision is a receipt for one exact confirmed publication.
ALTER TABLE werkversies ADD COLUMN deelverzoek TEXT;
ALTER TABLE persoonlijke_concepten ADD COLUMN deelverzoek TEXT;
ALTER TABLE paginas ADD COLUMN deelverzoek TEXT;
