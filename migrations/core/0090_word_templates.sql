CREATE TABLE iw_template_word_blobs (
  template_id TEXT NOT NULL REFERENCES iw_templates(id) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  data BLOB NOT NULL CHECK(length(data) <= 65536),
  PRIMARY KEY (template_id, part)
);
