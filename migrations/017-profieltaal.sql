ALTER TABLE personen ADD COLUMN profieltaal TEXT CHECK (profieltaal IN ('nl', 'en', 'de', 'it'));
ALTER TABLE personen ADD COLUMN profieltaal_subject TEXT;
ALTER TABLE personen ADD COLUMN profieltaal_gezien_op TEXT;
