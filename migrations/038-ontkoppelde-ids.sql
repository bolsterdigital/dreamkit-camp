-- SAM-131: a Dreamkit ID the owner unlinked from a person (unlinkPerson in src/domein/people.ts).
-- Such an ID never links again, whatever mail address comes with it: the account is gone, and
-- whoever turns up with its ID later is not that person. A session cookie names the ID as well,
-- so an old cookie never holds again either.
CREATE TABLE ontkoppelde_ids (
  subject TEXT PRIMARY KEY,
  persoon_id INTEGER NOT NULL REFERENCES personen(id),
  ontkoppeld_op TEXT NOT NULL
) STRICT;
