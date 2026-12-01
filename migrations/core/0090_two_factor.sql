ALTER TABLE oa_sessions ADD COLUMN second_factor TEXT CHECK(second_factor IN ('passkey','totp','recovery'));
ALTER TABLE oa_sessions ADD COLUMN factor_verified_at INTEGER;

CREATE TABLE oa_two_factor_policy (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 required INTEGER NOT NULL CHECK(required IN (0,1))
);
INSERT INTO oa_two_factor_policy VALUES(1,0);

CREATE TABLE oa_two_factor_members (
 operator_id TEXT PRIMARY KEY REFERENCES oa_operators(id),
 method TEXT NOT NULL CHECK(method IN ('passkey','totp')),
 credential TEXT NOT NULL,
 passkey_id TEXT UNIQUE,
 counter INTEGER NOT NULL,
 CHECK((method='passkey')=(passkey_id IS NOT NULL))
);

CREATE TABLE oa_two_factor_challenges (
 session_id TEXT PRIMARY KEY REFERENCES oa_sessions(id) ON DELETE CASCADE,
 id TEXT NOT NULL,
 operation TEXT NOT NULL CHECK(operation IN ('passkey-enroll','passkey-verify','totp-enroll')),
 payload TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX oa_two_factor_challenge_expiry ON oa_two_factor_challenges(expires_at);

CREATE TABLE oa_two_factor_recovery (
 operator_id TEXT NOT NULL REFERENCES oa_two_factor_members(operator_id),
 code_hash TEXT NOT NULL,
 used_at INTEGER,
 PRIMARY KEY(operator_id,code_hash)
);

CREATE TRIGGER iw_audit_two_factor_policy AFTER UPDATE OF required ON oa_two_factor_policy
WHEN OLD.required != NEW.required
BEGIN
 INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
 VALUES(lower(hex(randomblob(16))),strftime('%Y-%m-%dT%H:%M:%fZ','now'),
  (SELECT actor_id FROM iw_account_audit_context WHERE singleton=1),
  'two_factor.policy_changed','settings:two-factor',
  json_object('required',json(CASE OLD.required WHEN 1 THEN 'true' ELSE 'false' END)),
  json_object('required',json(CASE NEW.required WHEN 1 THEN 'true' ELSE 'false' END)));
END;

-- The token kind is immutable evidence of the first component of sign-in.
CREATE VIEW iw_session_sign_in AS
 SELECT s.id,s.second_factor,
  CASE s.kind
   WHEN 'native' THEN CASE t.kind WHEN 'invite' THEN 'emailed invitation link'
    WHEN 'magic' THEN 'emailed sign-in link' ELSE 'owner setup' END
   WHEN 'oidc' THEN 'single sign-on (OIDC)'
   WHEN 'password' THEN 'password'
   WHEN 'dev' THEN 'local development sign-in'
   WHEN 'review' THEN 'review sign-in'
  END AS primary_method
 FROM oa_sessions s LEFT JOIN oa_tokens t ON t.id=s.source_token_id;

CREATE TRIGGER iw_audit_two_factor_verified AFTER UPDATE OF second_factor ON oa_sessions
WHEN OLD.second_factor IS NULL AND NEW.second_factor IS NOT NULL
BEGIN
 INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
 SELECT lower(hex(randomblob(16))),strftime('%Y-%m-%dT%H:%M:%fZ',NEW.factor_verified_at/1000.0,'unixepoch'),
  NEW.operator_id,'two_factor.verified','session:'||NEW.id,NULL,
  json_object('signIn',primary_method,'secondFactor',second_factor)
 FROM iw_session_sign_in WHERE id=NEW.id;
END;
