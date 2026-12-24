ALTER TABLE pagina_bijlagen ADD COLUMN type TEXT NOT NULL DEFAULT 'application/pdf'
  CHECK (type IN ('application/pdf', 'video/mp4', 'image/webp', 'image/jpeg'));
