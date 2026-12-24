-- SAM-60: whether a person follows a task, as they chose it themselves (volgen.ts). Without a
-- row, who follows a task is derived as before (meldingen.ts, taskFollowers): the assignee, the
-- maker, whoever commented and whoever a standing reaction mentions. A row wins over the last
-- two: volgt = 1 adds a project member who sees the task; volgt = 0 takes the person off, until
-- a later reaction gives a new reason (they comment again, or someone mentions them again).
-- tot_reactie is the last reaction on the task when the choice was set (null: none yet); only
-- reactions after it count again. The assignee and the maker always follow; the API refuses
-- them `uit`. No event in the log: the choice is the person's own, and nobody else reads it.
CREATE TABLE taakvolgen (
  taak_id TEXT NOT NULL REFERENCES taken (id),
  persoon_id INTEGER NOT NULL REFERENCES personen (id),
  volgt INTEGER NOT NULL CHECK (volgt IN (0, 1)),
  tot_reactie INTEGER,
  gezet_op TEXT NOT NULL,
  PRIMARY KEY (taak_id, persoon_id)
);
