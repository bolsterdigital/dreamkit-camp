-- Optional context of a selection in the original revision. Keep both columns NULL
-- for older discussions: a single remaining occurrence need not be the original one.
ALTER TABLE passagegesprekken ADD COLUMN citaat_voor TEXT;
ALTER TABLE passagegesprekken ADD COLUMN citaat_na TEXT;
