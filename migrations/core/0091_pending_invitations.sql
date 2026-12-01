-- ADMIN-007: the hourly release pass scans only invitations waiting to be claimed.
CREATE INDEX iw_mail_pending_invitations ON iw_mail(envelope_id, created_at)
  WHERE kind='invitation' AND state='pending';
