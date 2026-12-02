-- API-001: OAuth clients and credentials belong to this installation, outside document archives.
CREATE TABLE iw_oauth_clients (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uri TEXT NOT NULL, scopes TEXT NOT NULL,
 created_at INTEGER NOT NULL, disabled_at INTEGER
);

CREATE TABLE iw_oauth_grants (
 id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES iw_oauth_clients(id), member_id TEXT NOT NULL,
 member_version INTEGER NOT NULL, member_role TEXT NOT NULL CHECK(member_role IN ('owner','admin','sender')),
 scopes TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER, suspended_at INTEGER
);
CREATE INDEX iw_oauth_grants_member ON iw_oauth_grants(member_id);
CREATE INDEX iw_oauth_grants_client ON iw_oauth_grants(client_id);

-- A pending consent is tied to the session that saw it. After approval, the
-- same row holds only the code hash and its exchange bindings.
CREATE TABLE iw_oauth_authorizations (
 id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES iw_oauth_clients(id), redirect_uri TEXT NOT NULL,
 scopes TEXT NOT NULL, challenge TEXT NOT NULL, state TEXT,
 session_id TEXT, member_id TEXT NOT NULL, member_version INTEGER NOT NULL, member_role TEXT NOT NULL,
 expires_at INTEGER NOT NULL, code_hash TEXT UNIQUE, grant_id TEXT REFERENCES iw_oauth_grants(id)
);
CREATE INDEX iw_oauth_authorizations_expiry ON iw_oauth_authorizations(expires_at);

CREATE TABLE iw_oauth_tokens (
 access_hash TEXT PRIMARY KEY, refresh_hash TEXT NOT NULL UNIQUE, grant_id TEXT NOT NULL REFERENCES iw_oauth_grants(id),
 access_expires_at INTEGER NOT NULL, refresh_used_at INTEGER
);
CREATE INDEX iw_oauth_tokens_grant ON iw_oauth_tokens(grant_id);

-- Remember authority loss immediately, even if the member regains access before
-- the next OAuth request. The same member and share changes suspend API keys.
CREATE TRIGGER iw_oauth_member_changed AFTER UPDATE OF status,role,version ON oa_operators
WHEN NEW.status<>'active' OR NEW.role<>OLD.role OR NEW.version<>OLD.version
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=NEW.id AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_member_deleted AFTER DELETE ON oa_operators
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.id AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_sender_narrowed AFTER UPDATE OF role ON iw_member_roles
WHEN OLD.role='sender' AND NEW.role<>'sender'
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.operator_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_sender_removed AFTER DELETE ON iw_member_roles WHEN OLD.role='sender'
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.operator_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_permission_lost AFTER UPDATE OF enabled ON iw_api_key_permissions
WHEN OLD.enabled=1 AND NEW.enabled=0
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.member_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_permission_removed AFTER DELETE ON iw_api_key_permissions WHEN OLD.enabled=1
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.member_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_share_narrowed AFTER UPDATE OF access ON iw_shares
WHEN OLD.access='edit' AND NEW.access='view'
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.operator_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_share_removed AFTER DELETE ON iw_shares
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.operator_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_template_share_narrowed AFTER UPDATE OF access ON iw_template_shares
WHEN OLD.access='edit' AND NEW.access='use'
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.operator_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_template_share_removed AFTER DELETE ON iw_template_shares
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.operator_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_folder_share_narrowed AFTER UPDATE OF access ON iw_envelope_folder_shares
WHEN OLD.access='edit' AND NEW.access='view'
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.operator_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_folder_share_removed AFTER DELETE ON iw_envelope_folder_shares
BEGIN UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_id=OLD.operator_id AND member_role='sender' AND suspended_at IS NULL; END;
CREATE TRIGGER iw_oauth_folder_moved AFTER UPDATE OF data ON iw_envelopes
WHEN json_extract(OLD.data,'$.folderId') IS NOT NULL AND json_extract(OLD.data,'$.folderId') IS NOT json_extract(NEW.data,'$.folderId')
BEGIN
 UPDATE iw_oauth_grants SET suspended_at=unixepoch()*1000 WHERE member_role='sender' AND suspended_at IS NULL
 AND member_id IN (
  SELECT operator_id FROM iw_envelope_folder_shares WHERE folder_id=json_extract(OLD.data,'$.folderId')
  UNION SELECT owner_id FROM iw_envelope_folders WHERE id=json_extract(OLD.data,'$.folderId')
 );
END;
