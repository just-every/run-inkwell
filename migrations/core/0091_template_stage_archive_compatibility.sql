-- Stage approvals are installation state. Named indexes are part of the
-- archive schema fingerprint even when their table's rows are excluded.
DROP INDEX IF EXISTS iw_template_stages_by_template;
