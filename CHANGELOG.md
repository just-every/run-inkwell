# Changelog

## 0.1.7 — 2026-12-27

Field outlines in the read-only page view now match the field's saved position and size, including small checkboxes and short fields at the edge of a page. Before, that view drew small fields larger than they are. A label that does not fit its field is hidden on the page but still read by screen readers. The field editor, signing, saved placements and signed documents do not change.

Keep rer 0.2.245 and existing installation settings. No new migrations.

To go back, serve v0.1.6 again on the same data and settings. Saved placements stay the same. The read-only view in v0.1.6 draws small fields too large again, so compare them with the field editor before moving anything.

## 0.1.6 — 2026-12-27

Copied and moved fields keep their page and exact placement after reopening a layout. Interrupted drags preserve the previous position, while percentage edits and compact handles keep small fields precise.

Keep rer 0.2.245 and existing installation settings. No new migrations.

To go back, serve v0.1.5 again on the same data and settings. Layouts, envelopes and signed documents keep the same fields, pages and positions on both versions.

## 0.1.5 — 2026-12-13

- You can fill in fields while the PDF loads. Sign document stays disabled until the server responds successfully to the request for the current PDF. This keeps the first view update from conflicting with your signature. If the server rejects the PDF request, the viewer shows an error and signing stays disabled.
- Version 0.1.4 was tagged but never published. Upgrading from 0.1.3 includes the changes below, including corrected HubSpot resends, signing brands, Word templates, staged approvals and onboarding handoffs. Native owner links open the workspace after setup in preview and demo. Business can verify the owner and revoke individual agent tokens. Installer grants remain disabled.
- Back up first and rehearse all 18 migrations from 0.1.3 on a restored copy. Preserve consent, pending approvals, settings and the migration ledger. Restore every unexpired token denial before resuming agent access.
- Restore a 0.1.3 archive into a fresh installation. For intermediate build 229b661d only, keep the original archive and any later erasure journal. Restore with rer 0.2.163 in an empty, isolated copy of that build. Stop the runtime, upgrade with the native migration history intact, then export with rer 0.2.245. Restore that export into a fresh installation and compare the original PDFs before resuming use.

## 0.1.4 — 2026-12-12

- Business can verify the active owner after setup and revoke one agent token without interrupting other agents. Installer grants remain disabled.
- Replay now advances across private agreements without exposing their events. Pass each returned cursor back unchanged until an empty page repeats it. Native agreement permissions still apply.
- Review a linked HubSpot contact’s corrected address and resend a bounced invitation. Inkwell also adds signing brands, Word templates, staged approvals, onboarding handoffs and account security controls.
- With rer 0.2.245, a fresh owner link opens the workspace directly after setup in both preview and demo. Back up first and rehearse all 18 pending migrations from 0.1.3 on a restored copy. Preserve settings and the migration ledger. Keep agent access paused during recovery until every unexpired denial is restored.
- Restore a 0.1.3 archive directly into a fresh installation. For a backup made by the intermediate HubSpot build (229b661d), keep the original archive and any later erasure journal. Restore it with rer 0.2.163 in an empty, isolated checkout of that build. Stop the local runtime, upgrade the copy with its native migration history intact, then use rer 0.2.245 to run `rer export` to make a new archive. Restore that archive into a fresh installation and verify the original PDFs before resuming use. Never edit the migration ledger.

## 0.1.3 — 2026-12-02

rer 0.2.163: setup finishes inside an agent sandbox that refuses ps.

The agent door admits no Business token before a signed policy envelope binds the Business, and a missing Business settings row counts as stopped (Base d2b8df88). No database migrations are added in this release.

## 0.1.2 — 2026-12-02

- Sign-in mail through a Business relay. `MAIL_FROM` and `MAIL_RELAY_URL` are switchable deploy settings beside `MAIL_PROVIDER` in `deploy.json`: the values the environment, an owned `--env-file` or a Business's `mail.sender` answer give are bound, and the shipped blank defaults bind only when none is given. Before, on Inkwell's pinned rer the relay's `MAIL_FROM` and `MAIL_RELAY_URL` never reached the Worker: the dry run passed, but the blank defaults were bound as plain values, so sign-in mail had no sender or relay. No migrations.

## 0.1.1 — 2026-11-30

- Release carries the site bundle.

## 0.1.0 — 2026-11-26

The first release. Inkwell sends a fixed PDF for ordered electronic signatures and keeps the executed file, certificate and audit trail in your own Cloudflare account.

Prepare Inkwell for hosted installation with a generated delivery descriptor, deployment specification, managed mail configuration and recorded shared-source provenance. Existing project and archive identities are preserved.

### What an owner gets

- **Ordered signing.** Prepare an envelope, place signature, text and date fields, and send it to one to five recipients in signing order. Preparation sends nothing; a person approves the send, and each next invitation goes out only after the previous signature is recorded.
- **Signer checks.** Each signer verifies an email code, consents and signs; the certificate records the code check, consent and order.
- **The record.** The executed PDF, certificate, audit JSON and handoff manifest download from the finished envelope, and **Verify stored artifacts** recomputes every fingerprint.
- **Agents prepare, people approve.** A preparation token can prepare an envelope but cannot approve, sign or read archives, and the audit trail names the agent.
- **Move in from DocuSeal.** A dry run, an approved import with a journal and an undo, keeping provider PDFs and their fingerprints.
- **Your data stays yours.** It lives in your own D1 database, with owner-authenticated backup and restore and erasure that a later restore cannot undo.

### Not in this release

Inkwell applies no qualified cryptographic PDF signature and does not decide whether a document may be signed electronically. The certificate is not identity verification or notarization.

### Upgrading

This is the first tagged release; every migration under `migrations/core` counts as added. Use the committed deployment specification and setup manifest.
