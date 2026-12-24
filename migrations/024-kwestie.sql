-- SAM-52: the key of the repo item a task or page mirrors, such as VBM-132
-- (_meta runbooks/kwestie-spiegels.md). Internal: only the owner token reads it (src/kwestie.ts).
-- A task without its own key answers to that of its page.
ALTER TABLE taken ADD COLUMN kwestie TEXT;
ALTER TABLE paginas ADD COLUMN kwestie TEXT;
CREATE INDEX taken_kwestie ON taken (kwestie) WHERE kwestie IS NOT NULL;
CREATE INDEX paginas_kwestie ON paginas (kwestie) WHERE kwestie IS NOT NULL;
