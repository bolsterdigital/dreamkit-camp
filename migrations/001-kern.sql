-- The core model (docs/reference/architectuur.md § Datamodel): organisations, projects,
-- people, memberships, briefings, tasks, comments and the event log. Applied by
-- src/db.ts at start; PRAGMA user_version records how far a database is.
--
-- Column names are the wire names: a row is the JSON the API returns, without a mapping
-- layer. Dates are ISO (YYYY-MM-DD), timestamps ISO 8601 in UTC; both sort as text.
-- No CHECK on values that will grow (herinneren, soort): SQLite cannot widen a CHECK
-- without rebuilding the table, so zod guards those at the edge.

CREATE TABLE organisaties (
  id INTEGER PRIMARY KEY,
  naam TEXT NOT NULL UNIQUE COLLATE NOCASE,
  aangemaakt TEXT NOT NULL
);

CREATE TABLE projecten (
  id INTEGER PRIMARY KEY,
  -- The address in URLs and the CLI; never changes once made.
  slug TEXT NOT NULL UNIQUE CHECK (slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*'),
  naam TEXT NOT NULL,
  organisatie_id INTEGER REFERENCES organisaties (id),
  status TEXT NOT NULL DEFAULT 'actief' CHECK (status IN ('actief', 'gearchiveerd')),
  aangemaakt TEXT NOT NULL,
  gewijzigd TEXT NOT NULL
);

CREATE TABLE personen (
  id INTEGER PRIMARY KEY,
  -- The Dreamkit ID (ZITADEL) subject; empty until the first login links it (SAM-2).
  subject TEXT UNIQUE,
  naam TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  -- Mail preferences (SAM-4): the daily digest, a snooze, an unsubscribe.
  digest INTEGER NOT NULL DEFAULT 1 CHECK (digest IN (0, 1)),
  snooze_tot TEXT,
  afgemeld_op TEXT,
  aangemaakt TEXT NOT NULL,
  gewijzigd TEXT NOT NULL
);

CREATE TABLE lidmaatschappen (
  persoon_id INTEGER NOT NULL REFERENCES personen (id),
  project_id INTEGER NOT NULL REFERENCES projecten (id),
  rol TEXT NOT NULL CHECK (rol IN ('beheerder', 'deelnemer')),
  aangemaakt TEXT NOT NULL,
  PRIMARY KEY (persoon_id, project_id)
);

CREATE INDEX lidmaatschappen_project ON lidmaatschappen (project_id);

CREATE TABLE briefings (
  -- 7 hex, random, like the tasks.
  id TEXT PRIMARY KEY CHECK (length(id) = 7 AND id NOT GLOB '*[^0-9a-f]*'),
  project_id INTEGER NOT NULL REFERENCES projecten (id),
  titel TEXT NOT NULL,
  -- Markdown.
  tekst TEXT NOT NULL DEFAULT '',
  klaar_als TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'concept' CHECK (status IN ('concept', 'gepubliceerd', 'afgerond')),
  aangemaakt TEXT NOT NULL,
  gewijzigd TEXT NOT NULL
);

CREATE INDEX briefings_project ON briefings (project_id);

CREATE TABLE taken (
  -- 7 hex, random; the stable reference is samen:task:<id>, the page /t/<id>.
  id TEXT PRIMARY KEY CHECK (length(id) = 7 AND id NOT GLOB '*[^0-9a-f]*'),
  project_id INTEGER NOT NULL REFERENCES projecten (id),
  briefing_id TEXT REFERENCES briefings (id),
  titel TEXT NOT NULL,
  -- Markdown.
  beschrijving TEXT NOT NULL DEFAULT '',
  -- JSON array of http(s) URLs.
  links TEXT NOT NULL DEFAULT '[]',
  toegewezen_aan INTEGER REFERENCES personen (id),
  deadline TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'klaar_gemeld', 'afgerond', 'vervallen')
  ),
  -- The reminder rule (architectuur § Herinneringsregels); its values are SAM-4's.
  herinneren TEXT NOT NULL DEFAULT 'standaard',
  klaar_gemeld_op TEXT,
  gesloten_op TEXT,
  aangemaakt TEXT NOT NULL,
  gewijzigd TEXT NOT NULL
);

CREATE INDEX taken_project ON taken (project_id, status);
CREATE INDEX taken_persoon ON taken (toegewezen_aan, status);
CREATE INDEX taken_briefing ON taken (briefing_id);

CREATE TABLE reacties (
  id INTEGER PRIMARY KEY,
  taak_id TEXT NOT NULL REFERENCES taken (id),
  -- Who wrote it, in the event log's actor form: eigenaar, agent:<naam>, persoon:<id>.
  auteur TEXT NOT NULL,
  tekst TEXT NOT NULL,
  aangemaakt TEXT NOT NULL
);

CREATE INDEX reacties_taak ON reacties (taak_id, id);

-- The log: every write leaves a row, and later every mail sent (SAM-4). The references
-- are plain columns, not foreign keys, so a line stays readable whatever happens to the
-- thing it is about. gegevens is a JSON object.
CREATE TABLE gebeurtenissen (
  id INTEGER PRIMARY KEY,
  tijd TEXT NOT NULL,
  actor TEXT NOT NULL,
  soort TEXT NOT NULL,
  project_id INTEGER,
  briefing_id TEXT,
  taak_id TEXT,
  persoon_id INTEGER,
  gegevens TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX gebeurtenissen_taak ON gebeurtenissen (taak_id, id);
CREATE INDEX gebeurtenissen_project ON gebeurtenissen (project_id, id);
CREATE INDEX gebeurtenissen_briefing ON gebeurtenissen (briefing_id, id);
