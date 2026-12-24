ALTER TABLE personen ADD COLUMN mailniveau TEXT NOT NULL DEFAULT 'alles'
  CHECK (mailniveau IN ('alles', 'dagmail', 'eigen-taken'));
ALTER TABLE personen ADD COLUMN direct_tot INTEGER NOT NULL DEFAULT 0;
UPDATE personen SET direct_tot = (SELECT coalesce(max(id), 0) FROM gebeurtenissen);

-- Rebuild the outbox and its two child tables in the same migration. Keep their ids,
-- retry state, and deferred news. Foreign keys stay enabled throughout.
ALTER TABLE mails RENAME TO oude_mails;
ALTER TABLE mail_taken RENAME TO oude_mail_taken;
ALTER TABLE mail_gebeurtenissen RENAME TO oude_mail_gebeurtenissen;

CREATE TABLE mails (
  id INTEGER PRIMARY KEY,
  persoon_id INTEGER NOT NULL REFERENCES personen (id),
  soort TEXT NOT NULL CHECK (soort IN ('toegewezen', 'herinnering', 'direct')),
  dag TEXT NOT NULL,
  onderwerp TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'wachtrij' CHECK (
    status IN ('wachtrij', 'verstuurd', 'mislukt', 'overgeslagen')
  ),
  pogingen INTEGER NOT NULL DEFAULT 0,
  fout TEXT,
  bericht_id TEXT,
  aangemaakt TEXT NOT NULL,
  verstuurd_op TEXT,
  volgende_poging TEXT
);
CREATE TABLE mail_taken (
  mail_id INTEGER NOT NULL REFERENCES mails (id),
  taak_id TEXT NOT NULL REFERENCES taken (id),
  stap TEXT NOT NULL,
  deadline TEXT,
  PRIMARY KEY (mail_id, taak_id)
);
CREATE TABLE mail_gebeurtenissen (
  mail_id INTEGER NOT NULL REFERENCES mails (id),
  gebeurtenis_id INTEGER NOT NULL,
  uitgesteld INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (mail_id, gebeurtenis_id)
);

INSERT INTO mails SELECT * FROM oude_mails;
INSERT INTO mail_taken SELECT * FROM oude_mail_taken;
INSERT INTO mail_gebeurtenissen SELECT * FROM oude_mail_gebeurtenissen;

DROP TABLE oude_mail_taken;
DROP TABLE oude_mail_gebeurtenissen;
DROP TABLE oude_mails;

CREATE UNIQUE INDEX mails_een_herinnering_per_dag ON mails (persoon_id, dag)
  WHERE soort = 'herinnering';
CREATE INDEX mails_wachtrij ON mails (status) WHERE status = 'wachtrij';
CREATE INDEX mails_direct_per_dag ON mails (persoon_id, dag) WHERE soort = 'direct';
CREATE INDEX mail_taken_taak ON mail_taken (taak_id);
CREATE INDEX mail_gebeurtenissen_uitgesteld ON mail_gebeurtenissen (mail_id) WHERE uitgesteld = 1;
