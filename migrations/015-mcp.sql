CREATE TABLE mcp_grants (
  digest BLOB PRIMARY KEY NOT NULL,
  persoon INTEGER NOT NULL REFERENCES personen(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  resource TEXT NOT NULL,
  -- A code carries its S256 challenge. An access token has no challenge.
  challenge TEXT,
  expires INTEGER NOT NULL
);
