-- ADMIN-002: a custody-only transfer has its own audit event.
-- Report a definition change only when the template content changes.
DROP TRIGGER iw_audit_template_update;

CREATE TRIGGER iw_audit_template_update AFTER UPDATE ON iw_templates
WHEN EXISTS(SELECT 1 FROM iw_account_audit_context WHERE singleton=1) AND (json_remove(OLD.data,'$.createdBy') IS NOT json_remove(NEW.data,'$.createdBy')
      OR OLD.folder_id IS NOT NEW.folder_id)
BEGIN
 INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
 VALUES(lower(hex(randomblob(16))),strftime('%Y-%m-%dT%H:%M:%fZ','now'),(SELECT actor_id FROM iw_account_audit_context WHERE singleton=1),'template.updated','template:'||NEW.id,
   json_set(json_object('title',json_extract(OLD.data,'$.title'),
     'filename',json_extract(OLD.data,'$.filename'),'version',COALESCE(json_extract(OLD.data,'$.version'),1),
     'originalSha256',json_extract(OLD.data,'$.originalSha256'),'folderId',OLD.folder_id,'tags',json_extract(OLD.data,'$.tags'),
     'roles',json((SELECT json_group_array(json_object('role',json_extract(value,'$.role'),'order',json_extract(value,'$.order'),'accessCode',json_extract(value,'$.accessCode'),'linkOnly',json_extract(value,'$.linkOnly'))) FROM json_each(OLD.data,'$.roles'))),
     'fields',json((SELECT json_group_array(json_object('id',json_extract(value,'$.id'),'type',json_extract(value,'$.type'),
       'signer',json_extract(value,'$.signer'),'page',json_extract(value,'$.page'),
       'x',json_extract(value,'$.x'),'y',json_extract(value,'$.y'),
       'width',json_extract(value,'$.width'),'height',json_extract(value,'$.height'),
       'required',json_extract(value,'$.required'),'requiredWhenField',json_extract(value,'$.requiredWhen.field'),
       'conditionField',json_extract(value,'$.condition.field'),'calculation',json_extract(value,'$.calculation'))) FROM json_each(OLD.data,'$.fields'))),
     'expiryDays',json_extract(OLD.data,'$.expiryDays'),'reminders',json_extract(OLD.data,'$.reminders'),'allowPaper',json_extract(OLD.data,'$.allowPaper'),'allowReassign',json_extract(OLD.data,'$.allowReassign')),'$.definitionChanged',0),
   json_set(json_object('title',json_extract(NEW.data,'$.title'),
     'filename',json_extract(NEW.data,'$.filename'),'version',COALESCE(json_extract(NEW.data,'$.version'),1),
     'originalSha256',json_extract(NEW.data,'$.originalSha256'),'folderId',NEW.folder_id,'tags',json_extract(NEW.data,'$.tags'),
     'roles',json((SELECT json_group_array(json_object('role',json_extract(value,'$.role'),'order',json_extract(value,'$.order'),'accessCode',json_extract(value,'$.accessCode'),'linkOnly',json_extract(value,'$.linkOnly'))) FROM json_each(NEW.data,'$.roles'))),
     'fields',json((SELECT json_group_array(json_object('id',json_extract(value,'$.id'),'type',json_extract(value,'$.type'),
       'signer',json_extract(value,'$.signer'),'page',json_extract(value,'$.page'),
       'x',json_extract(value,'$.x'),'y',json_extract(value,'$.y'),
       'width',json_extract(value,'$.width'),'height',json_extract(value,'$.height'),
       'required',json_extract(value,'$.required'),'requiredWhenField',json_extract(value,'$.requiredWhen.field'),
       'conditionField',json_extract(value,'$.condition.field'),'calculation',json_extract(value,'$.calculation'))) FROM json_each(NEW.data,'$.fields'))),
     'expiryDays',json_extract(NEW.data,'$.expiryDays'),'reminders',json_extract(NEW.data,'$.reminders'),'allowPaper',json_extract(NEW.data,'$.allowPaper'),'allowReassign',json_extract(NEW.data,'$.allowReassign')),'$.definitionChanged',CASE WHEN json_remove(OLD.data,'$.createdBy') IS NOT json_remove(NEW.data,'$.createdBy') THEN 1 ELSE 0 END));
END;
