CREATE TABLE iw_envelope_folder_group_shares (
 folder_id TEXT NOT NULL REFERENCES iw_envelope_folders(id),
 group_id TEXT NOT NULL REFERENCES iw_send_policy_scopes(id),
 access TEXT NOT NULL CHECK(access IN ('view','edit')),
 PRIMARY KEY(folder_id,group_id)
);
CREATE INDEX iw_envelope_folder_group_shares_group ON iw_envelope_folder_group_shares(group_id);

CREATE VIEW iw_workspace_group_members AS
 SELECT g.id AS group_id, o.id AS operator_id
 FROM iw_send_policy_scopes g JOIN json_each(g.data,'$.members') m
 JOIN oa_operators o ON o.id=m.value AND o.status='active'
 WHERE g.kind='group';

CREATE VIEW iw_envelope_folder_access AS
 SELECT folder_id,operator_id,access FROM iw_envelope_folder_shares
 UNION ALL
 SELECT s.folder_id,m.operator_id,s.access
 FROM iw_envelope_folder_group_shares s JOIN iw_workspace_group_members m ON m.group_id=s.group_id;

DROP VIEW iw_effective_shares;
CREATE VIEW iw_effective_shares AS
 SELECT envelope_id,operator_id,CASE WHEN max(edit)=1 THEN 'edit' ELSE 'view' END AS access FROM (
  SELECT envelope_id,operator_id,access='edit' AS edit FROM iw_shares
  UNION ALL SELECT e.id,s.operator_id,s.access='edit' FROM iw_envelopes e JOIN iw_envelope_folder_access s ON s.folder_id=json_extract(e.data,'$.folderId')
  UNION ALL SELECT e.id,f.owner_id,1 FROM iw_envelopes e JOIN iw_envelope_folders f ON f.id=json_extract(e.data,'$.folderId')
 ) GROUP BY envelope_id,operator_id;

DROP TRIGGER iw_api_keys_folder_moved;
CREATE TRIGGER iw_api_keys_folder_moved AFTER UPDATE OF data ON iw_envelopes
WHEN json_extract(OLD.data,'$.folderId') IS NOT NULL AND json_extract(OLD.data,'$.folderId') IS NOT json_extract(NEW.data,'$.folderId')
BEGIN
 UPDATE iw_api_keys SET suspended_at=COALESCE(suspended_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
 WHERE member_role='sender' AND member_id IN (
  SELECT operator_id FROM iw_envelope_folder_access WHERE folder_id=json_extract(OLD.data,'$.folderId')
  UNION SELECT owner_id FROM iw_envelope_folders WHERE id=json_extract(OLD.data,'$.folderId')
 );
END;
