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
