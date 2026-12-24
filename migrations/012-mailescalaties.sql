-- Pending until the escalation feed takes its next snapshot (SAM-22).
CREATE TABLE mailescalaties (
  persoon_id INTEGER NOT NULL REFERENCES personen(id),
  reden TEXT NOT NULL,
  tijd TEXT NOT NULL,
  actor TEXT NOT NULL,
  taken TEXT NOT NULL,
  tot TEXT,
  zelf_afgemeld INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (persoon_id, reden)
);
