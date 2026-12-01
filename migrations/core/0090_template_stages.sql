-- AGENT-001: stage mappings approve an exact template version in this installation.
CREATE TABLE iw_template_stages (
  stage_key TEXT PRIMARY KEY NOT NULL,
  stage TEXT NOT NULL,
  template_id TEXT NOT NULL REFERENCES iw_templates(id) ON DELETE CASCADE,
  template_version INTEGER NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL
);
CREATE INDEX iw_template_stages_by_template ON iw_template_stages(template_id, template_version);
