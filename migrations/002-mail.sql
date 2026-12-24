-- Mail and reminders (SAM-4, architectuur § Mail, § Herinneringsregels).
--
-- Two moments on a task, so the mailer can derive what is due without hooks in every write:
--   toegewezen_op  when the current assignee got the task; the mail at assignment goes once
--                  per assignment, after it (and only when the task is visible to them);
--   reeks_sinds    when the current reminder series started: on assignment, a new deadline or
--                  reopening. Reminders sent before it belong to an earlier series.
-- A task that already has an assignee counts as assigned when it was made.

ALTER TABLE taken ADD COLUMN toegewezen_op TEXT;
ALTER TABLE taken ADD COLUMN reeks_sinds TEXT;
UPDATE taken SET toegewezen_op = aangemaakt, reeks_sinds = aangemaakt
  WHERE toegewezen_aan IS NOT NULL;

-- Every mail, queued before it is sent: the outbox and the log in one. `dag` is the local
-- date (SAMEN_TZ) of the mail. A reminder mail that is not sent on purpose (digest uit) is a
-- row with status 'overgeslagen', so the series still moves on and still ends in an escalation.
CREATE TABLE mails (
  id INTEGER PRIMARY KEY,
  persoon_id INTEGER NOT NULL REFERENCES personen (id),
  soort TEXT NOT NULL CHECK (soort IN ('toegewezen', 'herinnering')),
  dag TEXT NOT NULL,
  onderwerp TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'wachtrij' CHECK (
    status IN ('wachtrij', 'verstuurd', 'mislukt', 'overgeslagen')
  ),
  pogingen INTEGER NOT NULL DEFAULT 0,
  fout TEXT,
  bericht_id TEXT,
  aangemaakt TEXT NOT NULL,
  verstuurd_op TEXT
);

-- Hooguit één herinneringsmail per persoon per dag, whatever the mailer thinks.
CREATE UNIQUE INDEX mails_een_herinnering_per_dag ON mails (persoon_id, dag)
  WHERE soort = 'herinnering';
CREATE INDEX mails_wachtrij ON mails (status) WHERE status = 'wachtrij';

-- Which tasks a mail is about, and as which step of their series:
-- toegewezen | voor | deadline | na1 | na2 | na3. `deadline` is the task's deadline then.
CREATE TABLE mail_taken (
  mail_id INTEGER NOT NULL REFERENCES mails (id),
  taak_id TEXT NOT NULL REFERENCES taken (id),
  stap TEXT NOT NULL,
  deadline TEXT,
  PRIMARY KEY (mail_id, taak_id)
);

CREATE INDEX mail_taken_taak ON mail_taken (taak_id);

CREATE INDEX gebeurtenissen_soort ON gebeurtenissen (soort, id);
