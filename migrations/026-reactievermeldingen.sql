-- SAM-58: who a reaction under a task mentions with @. The same shape as passagevermeldingen
-- (migration 018). Only reactions under a task write here (taakvermeldingen.ts); a mentioned
-- person follows the task from then on (meldingen.ts), as long as the reaction is not withdrawn.
CREATE TABLE reactievermeldingen (
  reactie_id INTEGER NOT NULL REFERENCES reacties (id),
  persoon_id INTEGER NOT NULL REFERENCES personen (id),
  PRIMARY KEY (reactie_id, persoon_id)
);

CREATE INDEX reactievermeldingen_persoon ON reactievermeldingen (persoon_id);
