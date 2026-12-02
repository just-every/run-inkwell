-- ADMIN-008 extends the existing append-only scope audit with sender permissions and team assignment.
DROP TRIGGER iw_audit_send_scope_history;
CREATE TRIGGER iw_audit_send_scope_history AFTER INSERT ON iw_send_policy_scope_versions
BEGIN
 INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
 WITH snapshots(side,data) AS (VALUES ('before',NEW.before_value),('after',NEW.after_value)),
 projected AS (
   SELECT side, iif(json_type(data)='object', json_patch(json_object(
     'kind',iif(json_extract(data,'$.kind') IN ('group','profile'),json_extract(data,'$.kind'),NULL),
     'name',iif(json_type(data,'$.name')='text',json_extract(data,'$.name'),NULL),
     'members',json(iif(json_type(data,'$.members')='array',(SELECT json_group_array(value) FROM json_each(data,'$.members') WHERE type='text'),'null')),
     'version',iif(json_type(data,'$.version') IN ('integer','real'),json_extract(data,'$.version'),NULL)
   ), iif(json_extract(data,'$.kind')='group' AND json_type(data,'$.profileId')='text',
     json_object('profileId',json_extract(data,'$.profileId')),
     iif(json_extract(data,'$.kind')='profile' AND json_type(data,'$.permissions')='object',
       json_object('permissions',json_object(
         'templatesOnly',json(iif(json_type(data,'$.permissions.templatesOnly')='true','true','false')),
         'bulkSend',json(iif(json_type(data,'$.permissions.bulkSend')='true','true','false'))
       )), '{}'))
   ), NULL) AS value FROM snapshots
 )
 SELECT lower(hex(randomblob(16))),NEW.at,NEW.actor,'send_policy_scope.changed','send-policy-scope:'||NEW.id,
   (SELECT value FROM projected WHERE side='before'),(SELECT value FROM projected WHERE side='after');
END;
