-- SAM-144: a language model outside Camp may write the opening of the message
-- (src/mail/opening.ts). Off until the owner turns it on for an organisation; a project without
-- an organisation has no such setting and is always off.
ALTER TABLE organisaties ADD COLUMN opening INTEGER NOT NULL DEFAULT 0 CHECK (opening IN (0, 1));
-- What it wrote for a mail, and the fingerprint of what it was asked. The fingerprint is there
-- before the call, so a mail asks once, whatever happens to the answer.
ALTER TABLE mails ADD COLUMN opening TEXT;
ALTER TABLE mails ADD COLUMN opening_bron TEXT;
