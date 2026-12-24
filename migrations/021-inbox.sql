CREATE TABLE inboxitems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  persoon INTEGER NOT NULL REFERENCES personen(id) ON DELETE CASCADE,
  gebeurtenis INTEGER NOT NULL REFERENCES gebeurtenissen(id) ON DELETE CASCADE,
  gelezen INTEGER NOT NULL DEFAULT 0 CHECK (gelezen IN (0,1)),
  UNIQUE (persoon, gebeurtenis)
);

CREATE TABLE wachtende_toewijzingen (
  taak TEXT PRIMARY KEY REFERENCES taken(id) ON DELETE CASCADE,
  gebeurtenis INTEGER NOT NULL REFERENCES gebeurtenissen(id) ON DELETE CASCADE
);
