# Member groups and permission profiles for sending

Settings → Send policies selects the whole account or an existing member group or
permission profile. A send combines the account policy with every group and
profile assigned to its principal. Scopes can only narrow the account: restrictive
modes win, template lists intersect, approval requirements accumulate, and any
scope can refuse a scheduled release. Every scope starts with person mode for ad hoc, template and bulk sends, and off
for web-form and API sends. Every applicable scope must opt in before a policy
send can release.

In Settings → Sender profiles and teams, an owner or admin can assign a profile
directly to members or choose a profile for a team. Templates-only applies
if any assigned profile selects it and limits senders to existing templates.
A sender needs at least one assigned profile that allows bulk sending. Owners
and admins have bulk access through their role. Removing the last grant holds
unsent batch rows. A restored grant lets the sender approve a new preview.

The current member-group/profile HTTP door is for a signed-in owner or admin:

- `GET /api/inkwell/send-policy-scopes` lists scopes and their current per-source policies.
- `POST /api/inkwell/send-policy-scopes` creates or saves a scope with `commandId`,
  `kind` (`group` or `profile`), `name`, `members` (active member IDs), and
  `expectedVersion` (0 for creation). For an update, also supply `id` and the
  returned version. Add `permissions: { templatesOnly, bulkSend }` with boolean
  values on a profile. On a team, use `profileId` to assign a profile or `null` to
  clear the assignment. Member IDs come from `GET /api/inkwell` as an owner/admin.
- A membership save needs a sign-in no older than 15 minutes and keeps an immutable
  before/after entry. Retry the same command ID to retrieve its original receipt.
- `account.send_policy` accepts `scope` and `scopeId` together with its existing
  source, expected version, mode, templates, approval, deferral and reason fields.
  Making a source autonomous or widening its templates also needs a fresh sign-in.

Record access follows the existing roles and shares. ADMIN-002 covers group
sharing and departure. ADMIN-008 tracks the remaining permission flags.
API keys and preparation tokens cannot manage scopes. A request and every deferred
release fence the complete live membership set and every contributing policy
version in the invitation batch. A held draft needs fresh eligibility confirmation
and never releases merely because a restriction is removed.

Scope memberships/history are installation state and are excluded from document
archives like roles and shares. The account audit log includes the changes with before and after values.
ADMIN-005 tracks archive restore of this history.
