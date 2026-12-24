CREATE TABLE passagegesprekken (
  id INTEGER PRIMARY KEY,
  pagina_id TEXT NOT NULL REFERENCES paginas (id),
  -- Revision identifier from the page at the moment the quote was selected.
  versie TEXT NOT NULL,
  citaat TEXT NOT NULL,
  auteur TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'opgelost', 'gearchiveerd')),
  aangemaakt TEXT NOT NULL,
  gewijzigd TEXT NOT NULL
);

CREATE INDEX passagegesprekken_pagina ON passagegesprekken (pagina_id, id);

CREATE TABLE passagereacties (
  id INTEGER PRIMARY KEY,
  gesprek_id INTEGER NOT NULL REFERENCES passagegesprekken (id),
  auteur TEXT NOT NULL,
  tekst TEXT NOT NULL,
  aangemaakt TEXT NOT NULL
);

CREATE INDEX passagereacties_gesprek ON passagereacties (gesprek_id, id);

CREATE TABLE passagevermeldingen (
  reactie_id INTEGER NOT NULL REFERENCES passagereacties (id),
  persoon_id INTEGER NOT NULL REFERENCES personen (id),
  PRIMARY KEY (reactie_id, persoon_id)
);
