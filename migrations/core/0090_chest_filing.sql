CREATE TABLE iw_filing_rules_chest (
 template_id TEXT NOT NULL REFERENCES iw_templates(id) ON DELETE CASCADE,
 provider TEXT NOT NULL CHECK(provider IN ('box','dropbox','google','sharepoint','chest')),
 folder TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 version INTEGER NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL,
 folder_ref TEXT,
 PRIMARY KEY(template_id,provider)
);
INSERT INTO iw_filing_rules_chest SELECT template_id,provider,folder,enabled,version,actor,at,folder_ref FROM iw_filing_rules;
DROP TABLE iw_filing_rules;
ALTER TABLE iw_filing_rules_chest RENAME TO iw_filing_rules;
