CREATE TABLE oa_scim_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  token_hash TEXT
);

CREATE TABLE oa_scim_users (
  operator_id TEXT PRIMARY KEY REFERENCES oa_operators(id) ON DELETE CASCADE,
  external_id TEXT UNIQUE
);
