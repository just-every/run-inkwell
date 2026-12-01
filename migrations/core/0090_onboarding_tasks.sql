CREATE TABLE iw_onboarding_rules (
 template_id TEXT PRIMARY KEY REFERENCES iw_templates(id) ON DELETE CASCADE,
 revision TEXT NOT NULL,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 title TEXT NOT NULL,
 assignee_id TEXT NOT NULL,
 due_days INTEGER NOT NULL CHECK(due_days BETWEEN 1 AND 365)
);

CREATE TABLE iw_onboarding_handoffs (
 envelope_id TEXT PRIMARY KEY REFERENCES iw_envelopes(id) ON DELETE CASCADE,
 id TEXT NOT NULL UNIQUE,
 template_id TEXT NOT NULL,
 rule_revision TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','assigned','rule_revoked','member_inactive')),
 at TEXT,
 signed_sha256 TEXT,
 task_title TEXT,
 assignee_id TEXT,
 due_date TEXT,
 CHECK((state='pending' AND at IS NULL AND signed_sha256 IS NULL)
    OR (state<>'pending' AND at IS NOT NULL AND signed_sha256 IS NOT NULL)),
 CHECK((state='assigned' AND task_title IS NOT NULL AND assignee_id IS NOT NULL AND due_date IS NOT NULL)
    OR (state<>'assigned' AND task_title IS NULL AND assignee_id IS NULL AND due_date IS NULL))
);
CREATE INDEX iw_onboarding_activity ON iw_onboarding_handoffs(at DESC,id DESC) WHERE state<>'pending';
