-- Retry spread over hours (SAM-5, architectuur § Mail). After a failed send a mail waits until
-- `volgende_poging` before it is tried again: soon at first, then every hour, so an outage of
-- an hour at TEM costs no reminder. NULL means: try at the next tick.

ALTER TABLE mails ADD COLUMN volgende_poging TEXT;
