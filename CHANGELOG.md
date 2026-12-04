# Changelog

## 0.1.4 — 2026-12-04

- Inkwell pins rer 0.2.191 with the current Base agent door and Business settings.
  Deployment smoke can check the configured owner-mail sender and its acceptance receipt.
- Company setup fills a public signing guide with the company
  name, introduction and support mailbox. Staff use the native workspace.
- The agreement agent door proves its authentication challenge and the five
  declared tools through authenticated MCP discovery.
- Shared agent instructions cover setup, adaptation, deployment and upgrades.
- Additive migrations bound agent replay and preserve policy and roster retirement
  digests. RELEASE.json lists all migrations since 0.1.3.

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
