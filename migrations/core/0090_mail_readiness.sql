-- ADMIN-007: setup records and the owner's override are scoped to the sending configuration.
CREATE TABLE iw_mail_readiness (
  provider TEXT NOT NULL,
  domain TEXT NOT NULL,
  records TEXT NOT NULL,
  override_by TEXT,
  override_at TEXT,
  override_reason TEXT,
  PRIMARY KEY (provider, domain)
);

CREATE TRIGGER iw_audit_mail_readiness_insert AFTER INSERT ON iw_mail_readiness
WHEN NEW.override_at IS NOT NULL
BEGIN
  INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
  VALUES(lower(hex(randomblob(16))),NEW.override_at,NEW.override_by,'mail.readiness.overridden','mail:'||NEW.domain,
    NULL,json_object('provider',NEW.provider,'domain',NEW.domain));
END;

CREATE TRIGGER iw_audit_mail_readiness_update AFTER UPDATE OF override_at ON iw_mail_readiness
WHEN OLD.override_at IS NULL AND NEW.override_at IS NOT NULL
BEGIN
  INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
  VALUES(lower(hex(randomblob(16))),NEW.override_at,NEW.override_by,'mail.readiness.overridden','mail:'||NEW.domain,
    NULL,json_object('provider',NEW.provider,'domain',NEW.domain));
END;

-- Keep this milestone when envelopes and their mail are purged.
CREATE TABLE iw_first_mail_invitation (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  sent_at TEXT NOT NULL
);

-- Installations already sending real invitations have passed the first-send milestone.
INSERT INTO iw_first_mail_invitation(singleton,sent_at)
  SELECT 1,min(sent_at) FROM iw_mail
  WHERE kind='invitation' AND sent_at IS NOT NULL AND provider IN ('resend','sendgrid','cloudflare','rer')
  HAVING count(*) > 0;

CREATE TRIGGER iw_record_first_mail_invitation AFTER UPDATE OF sent_at ON iw_mail
WHEN NEW.kind='invitation' AND NEW.state='sent' AND NEW.sent_at IS NOT NULL
  AND NEW.provider IN ('resend','sendgrid','cloudflare','rer')
BEGIN
  INSERT OR IGNORE INTO iw_first_mail_invitation(singleton,sent_at) VALUES(1,NEW.sent_at);
END;
