-- Keep opaque per-source checkpoints after erasure, so an old file cannot resurrect a record.
CREATE TABLE iw_docusign_sources (
 id TEXT PRIMARY KEY,
 digest TEXT NOT NULL,
 target_id TEXT NOT NULL
);
