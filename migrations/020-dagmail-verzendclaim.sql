ALTER TABLE mails ADD COLUMN verzendclaim_tot TEXT;
ALTER TABLE mails ADD COLUMN verzendclaim_aan TEXT;

-- The old outbox did not record whether a failed attempt reached the provider.
-- Let the mailer escalate unresolved attempts from before the deploy.
UPDATE mails SET verzendclaim_tot = aangemaakt
WHERE soort = 'herinnering' AND status = 'wachtrij' AND pogingen > 0;
