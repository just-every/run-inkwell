-- Add the zone to new envelope-default change records. Existing audit entries are append-only.
DROP TRIGGER iw_audit_envelope_default_history;

CREATE TRIGGER iw_audit_envelope_default_history AFTER INSERT ON iw_envelope_default_versions
BEGIN
  INSERT INTO iw_account_audit(id,at,actor_id,action,target,before_json,after_json)
  WITH snapshots(side, value) AS (
    VALUES ('before', NEW.before_value), ('after', NEW.after_value)
  ), summaries AS (
    SELECT side, json_object(
      'disclosureText', CASE WHEN json_type(value,'$.disclosureText')='text' THEN json_extract(value,'$.disclosureText') END,
      'adoptionMethods', json(CASE WHEN json_type(value,'$.adoptionMethods')='array' THEN
        (SELECT json_group_array(method.value) FROM json_each(snapshots.value,'$.adoptionMethods') method
         WHERE method.type='text' AND method.value IN ('typed','drawn','uploaded')) ELSE 'null' END),
      'authentication', CASE WHEN json_extract(value,'$.authentication') IN ('email','link') THEN json_extract(value,'$.authentication') END,
      'allowReassignment', json(CASE WHEN json_type(value,'$.allowReassignment')='true' OR json_extract(value,'$.allowReassignment')=1 THEN 'true' ELSE 'false' END),
      'hideDocumentsWithoutFields', json(CASE WHEN json_type(value,'$.hideDocumentsWithoutFields')='true' OR json_extract(value,'$.hideDocumentsWithoutFields')=1 THEN 'true' ELSE 'false' END),
      'expiryDays', CASE WHEN json_type(value,'$.expiryDays') IN ('integer','real') THEN json_extract(value,'$.expiryDays') END,
      'reminders', json(CASE WHEN json_type(value,'$.reminders')='object' THEN json_object(
        'afterDays', CASE WHEN json_type(value,'$.reminders.afterDays') IN ('integer','real') THEN json_extract(value,'$.reminders.afterDays') END,
        'everyDays', CASE WHEN json_type(value,'$.reminders.everyDays') IN ('integer','real') THEN json_extract(value,'$.reminders.everyDays') END
      ) ELSE 'null' END),
      'timeZone', CASE WHEN json_extract(value,'$.timeZone') IN (
        'America/New_York','America/Chicago','America/Denver','America/Phoenix','America/Los_Angeles','America/Anchorage','Pacific/Honolulu'
      ) THEN json_extract(value,'$.timeZone') END,
      'version', CASE WHEN json_type(value,'$.version') IN ('integer','real') THEN json_extract(value,'$.version') END
    ) AS summary FROM snapshots
  )
  SELECT lower(hex(randomblob(16))), NEW.at, NEW.actor, 'envelope_defaults.changed', 'settings:envelope_defaults',
    (SELECT summary FROM summaries WHERE side='before'), (SELECT summary FROM summaries WHERE side='after');
END;
