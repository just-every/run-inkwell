-- PREP-006: a completed restore requires fresh detection consent. Run in
-- the archive publication transaction across browser, CLI and retries.
CREATE TRIGGER iw_document_detection_restore
AFTER UPDATE OF phase ON rer_portability_jobs
WHEN NEW.kind = 'import' AND NEW.phase = 'complete' AND OLD.phase <> 'complete'
BEGIN
  DELETE FROM iw_settings WHERE key IN ('document_detection', 'document_detection_healthcare');
END;
