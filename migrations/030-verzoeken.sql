-- SAM-96: verzoeken, a kind of page for wishes and questions about a site (brief
-- docs/plans/briefs/verzoeken.md, besluit Jaap 2026-12-17). Every column is NULL on a page of
-- another kind. No CHECK on the values: the lists may grow, zod and verzoeken.ts guard them.
--
-- verzoek          JSON object with type and the fixed questions (doel, nu, plek, hoe_vaak, voor)
-- verzoek_status   ingediend, vragen_open, in_behandeling, live, niet_nu; a vraag: beantwoord
-- samenvatting     "Zo begrijp ik het", written by a beheerder
-- samenvatting_op  last version timestamp, retained internally even if the summary is cleared
-- bevestigd_op     when the author confirmed that version; cleared when the summary changes
ALTER TABLE paginas ADD COLUMN verzoek TEXT;
ALTER TABLE paginas ADD COLUMN verzoek_status TEXT;
ALTER TABLE paginas ADD COLUMN samenvatting TEXT;
ALTER TABLE paginas ADD COLUMN samenvatting_op TEXT;
ALTER TABLE paginas ADD COLUMN bevestigd_op TEXT;
CREATE INDEX paginas_verzoek_status ON paginas (project_id, verzoek_status)
  WHERE verzoek_status IS NOT NULL;

-- An edit of the questions is kept like an edit of the text: nothing is lost.
ALTER TABLE pagina_versies ADD COLUMN verzoek TEXT;

-- Who supports a verzoek: one row per person, taken back by deleting it. Not on one's own.
CREATE TABLE verzoeksteun (
  pagina_id TEXT NOT NULL REFERENCES paginas (id),
  persoon_id INTEGER NOT NULL REFERENCES personen (id),
  aangemaakt TEXT NOT NULL,
  PRIMARY KEY (pagina_id, persoon_id)
);
