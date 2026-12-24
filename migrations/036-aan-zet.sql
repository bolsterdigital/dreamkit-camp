-- SAM-141: whose turn a task is (src/domein/aan-zet.ts).
-- A comment moves the turn unless its writer says it does not: the assignee comes back to it, or
-- someone only reports something. The default holds for every comment from before this migration.
ALTER TABLE reacties ADD COLUMN verlegt_beurt INTEGER NOT NULL DEFAULT 1
  CHECK (verlegt_beurt IN (0, 1));
-- A concept under a task keeps the choice of the agent that wrote it.
ALTER TABLE concepten ADD COLUMN verlegt_beurt INTEGER NOT NULL DEFAULT 1
  CHECK (verlegt_beurt IN (0, 1));
-- What the task asks, in one line; NULL shows the title. The API holds it to 140 characters.
ALTER TABLE taken ADD COLUMN vraag TEXT;
