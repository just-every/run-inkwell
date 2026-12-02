-- The last successful sync of this provider identity. Existing rows gain evidence on their next sync.
ALTER TABLE iw_hubspot_sources ADD COLUMN synced_at TEXT;
