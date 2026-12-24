-- SAM-53: a reaction an agent sets ready for the owner (_meta runbooks/kwestie-spiegels.md § 4).
-- Its own table, not a status on reacties: no reader of reacties, passagereacties or the event
-- log (meldingen, mail, unread counts, followers, the inbox) can see a concept, because none of
-- them reads this table. Placing one writes the ordinary reaction and deletes the row;
-- deleting one leaves nothing. Only the owner reads it (src/concepten.ts).
CREATE TABLE concepten (
  id INTEGER PRIMARY KEY,
  taak_id TEXT REFERENCES taken (id),
  pagina_id TEXT REFERENCES paginas (id),
  -- Set for a reply in a passage conversation; pagina_id is then the page of that thread.
  gesprek_id INTEGER REFERENCES passagegesprekken (id),
  auteur TEXT NOT NULL,
  oorsprong TEXT,
  tekst TEXT NOT NULL,
  aangemaakt TEXT NOT NULL,
  gewijzigd TEXT NOT NULL,
  CHECK ((taak_id IS NULL) <> (pagina_id IS NULL)),
  CHECK (gesprek_id IS NULL OR pagina_id IS NOT NULL)
);

CREATE INDEX concepten_taak ON concepten (taak_id) WHERE taak_id IS NOT NULL;
CREATE INDEX concepten_pagina ON concepten (pagina_id) WHERE pagina_id IS NOT NULL;
