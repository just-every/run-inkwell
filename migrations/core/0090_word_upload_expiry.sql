ALTER TABLE iw_pdf_uploads ADD COLUMN expires_at INTEGER;
CREATE INDEX iw_pdf_upload_expiry ON iw_pdf_uploads(expires_at) WHERE expires_at IS NOT NULL;
