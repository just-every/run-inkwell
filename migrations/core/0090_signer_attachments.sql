CREATE TABLE iw_signer_attachment_parts (
  envelope_id TEXT NOT NULL,
  signer INTEGER NOT NULL,
  field TEXT NOT NULL,
  part INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  media_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  data BLOB NOT NULL CHECK(length(data) < 102400),
  PRIMARY KEY(envelope_id, signer, field, part),
  FOREIGN KEY(envelope_id, signer) REFERENCES iw_signers(envelope_id, signer) ON DELETE CASCADE
);

CREATE TRIGGER iw_clear_replaced_signer_attachments AFTER UPDATE OF token_hash ON iw_signers
WHEN NEW.token_hash IS NOT OLD.token_hash
BEGIN
  DELETE FROM iw_signer_attachment_parts WHERE envelope_id=OLD.envelope_id AND signer=OLD.signer;
END;

CREATE TRIGGER iw_clear_stopped_signer_attachments AFTER UPDATE OF data ON iw_envelopes
WHEN json_extract(NEW.data, '$.status') IN ('voided', 'declined', 'expired')
BEGIN
  DELETE FROM iw_signer_attachment_parts WHERE envelope_id=NEW.id;
END;
