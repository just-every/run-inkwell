-- Seed the disabled state on fresh installs and retain existing credentials.
INSERT INTO oa_scim_settings(singleton,token_hash) VALUES(1,NULL)
ON CONFLICT(singleton) DO NOTHING;

-- Record credential changes in the same transaction, omitting both digests.
CREATE TRIGGER iw_audit_scim_settings_update AFTER UPDATE OF token_hash ON oa_scim_settings
WHEN OLD.token_hash IS NOT NEW.token_hash
 AND EXISTS(SELECT 1 FROM iw_account_audit_context WHERE singleton=1)
BEGIN
 INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
 VALUES(lower(hex(randomblob(16))),strftime('%Y-%m-%dT%H:%M:%fZ','now'),
  (SELECT actor_id FROM iw_account_audit_context WHERE singleton=1),
  CASE WHEN OLD.token_hash IS NULL THEN 'scim.enabled'
       WHEN NEW.token_hash IS NULL THEN 'scim.disabled' ELSE 'scim.rotated' END,
  'settings:scim',
  json_object('enabled',json(CASE WHEN OLD.token_hash IS NULL THEN 'false' ELSE 'true' END)),
  json_object('enabled',json(CASE WHEN NEW.token_hash IS NULL THEN 'false' ELSE 'true' END)));
END;
