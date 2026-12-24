-- The owner in the app (SAM-18, besluit Jaap 2026-12-04): one person carries the flag
-- `eigenaar`. In the app he sees and manages every project without a membership (access.ts),
-- and what the owner token does without X-Samen-Agent is logged as that person (app.ts).
-- At most one person has it: the partial unique index below is the database's own limit, so
-- no route, script or hand-edit can give it to a second person while the first still has it.

ALTER TABLE personen ADD COLUMN eigenaar INTEGER NOT NULL DEFAULT 0 CHECK (eigenaar IN (0, 1));

CREATE UNIQUE INDEX personen_een_eigenaar ON personen (eigenaar) WHERE eigenaar = 1;
