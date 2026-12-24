-- The briefing becomes a page (SAM-7 deel A, docs/plans/briefs/sam-7-paginas.md): one table
-- for every piece to read in a project, with a `soort` (briefing, notitie, plan, idee).
-- Renamed in place, not copied: ALTER TABLE … RENAME keeps every row and the indexes, and
-- rewrites the REFERENCES in taken. The indexes get the new name too, so the schema reads as
-- one model.
--
-- The log is history and is not rewritten: old lines keep their soort `briefing.*` and the
-- key `briefing` in gegevens. Only the column that points at the page is renamed.

ALTER TABLE briefings RENAME TO paginas;
ALTER TABLE taken RENAME COLUMN briefing_id TO pagina_id;
ALTER TABLE gebeurtenissen RENAME COLUMN briefing_id TO pagina_id;

DROP INDEX briefings_project;
CREATE INDEX paginas_project ON paginas (project_id);
DROP INDEX taken_briefing;
CREATE INDEX taken_pagina ON taken (pagina_id);
DROP INDEX gebeurtenissen_briefing;
CREATE INDEX gebeurtenissen_pagina ON gebeurtenissen (pagina_id, id);

-- No CHECK: the list will grow, and zod guards it at the edge (like herinneren).
ALTER TABLE paginas ADD COLUMN soort TEXT NOT NULL DEFAULT 'briefing';

-- Who made the page, in the log's actor form (eigenaar, agent:<naam>, persoon:<id>). Needed
-- once deelnemers may write some kinds of page (deel C); taken from the log now, so it never
-- has to be guessed for the old rows. A page without a creation line keeps NULL.
ALTER TABLE paginas ADD COLUMN auteur TEXT;
UPDATE paginas SET auteur = (
  SELECT g.actor FROM gebeurtenissen g
  WHERE g.pagina_id = paginas.id AND g.soort = 'briefing.aangemaakt'
  ORDER BY g.id LIMIT 1
);
