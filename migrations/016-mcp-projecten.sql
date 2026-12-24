ALTER TABLE mcp_grants ADD COLUMN projecten_aanmaken INTEGER NOT NULL DEFAULT 0
  CHECK (projecten_aanmaken IN (0, 1));
