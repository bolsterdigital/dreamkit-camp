-- News already selected for a mail that was paused before transport accepted it.
-- The next daily mail claims these event ids and checks visibility again.
ALTER TABLE mail_gebeurtenissen ADD COLUMN uitgesteld INTEGER NOT NULL DEFAULT 0;
CREATE INDEX mail_gebeurtenissen_uitgesteld ON mail_gebeurtenissen (mail_id) WHERE uitgesteld = 1;
