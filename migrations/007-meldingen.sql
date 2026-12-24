-- Meldingen deel 1 (SAM-19, docs/plans/briefs/sam-19-21-meldingen.md): what someone hears
-- is derived from the task, the page and the log (meldingen.ts); there is no follow table.
--
-- nieuws_tot  the last event the daily mail looked at for this person: "Sinds de vorige mail"
--             is what comes after it. Starts at the newest event, so nobody gets the history.
-- nieuws_dag  the local day the daily pass last weighed this person's news: once a day, at
--             the mail hour, so news after it waits for the next morning.

ALTER TABLE personen ADD COLUMN nieuws_tot INTEGER NOT NULL DEFAULT 0;
ALTER TABLE personen ADD COLUMN nieuws_dag TEXT;
UPDATE personen SET nieuws_tot = (SELECT coalesce(max(id), 0) FROM gebeurtenissen);

-- Which events a daily mail carries under "Sinds de vorige mail". Like mail_taken: the lines
-- are written again when the mail goes, with current titles, and an event the person no
-- longer sees by then is left out.
CREATE TABLE mail_gebeurtenissen (
  mail_id INTEGER NOT NULL REFERENCES mails (id),
  gebeurtenis_id INTEGER NOT NULL,
  PRIMARY KEY (mail_id, gebeurtenis_id)
);
