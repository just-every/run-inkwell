Inkwell uses Base’s shared door through its production Worker at `/mcp`,
`/api/rer/agent-policy`, `/agents` and the native person approval and audit doors.
MCP versions 2026-07-28 and 2025-11-25 use one registry. The runtime source is
pinned to Base `2135c394939f4a737adabdc8003b0e667b31ac5a` (rer 0.2.91);
the CLI dependency is separately pinned to released `@runeditrun/rer@0.2.91`.

The declared subset is tools, resources, policy, pause, audit and idempotency.
The agreement-operations target also covers a seeded week, integrations,
autonomous release, signature and filing.

## Supported agreement work

- `inkwell.drafts.prepare.prep_001` prepares an internal agreement. Scope:
  `agreements:prepare`. Classes: standard, sensitive. Clauses: PREP-001,
  PREP-003, DELEGATE-001, AGENT-001.
- `inkwell.envelopes.manage.manage_005` inspects an agreement summary. Scope:
  `agreements:read`. Class: sensitive. Clauses: ACCESS-001, MANAGE-005,
  RECORD-002.
- `inkwell.records.verify.record_001` checks real artifact integrity. Scope:
  `agreements:read`. Class: standard. Clauses: RECORD-001, RECORD-002.
- `inkwell.workspace.snapshot` lists visible native record revisions. Scope:
  `agreements:read`. Class: standard. Clauses: ACCESS-001, MANAGE-001.

Preparation calls the same `prepareEnvelope` and `readDraft` path as the UI:
fixed PDF bytes, document custody, native recipient and field validation, current
roles and atomic persistence remain authoritative. It creates an internal draft.
A person must still review the exact bytes and authorize sending through Inkwell’s
native confirmation. Company approval of preparation does not authorize release.
The exact proposed input digest, filename, title and recipients form the held
approval summary. Native preparation records `<agent> for <person>` and retains
both native identities and the actual named company approvers.

## Read agreement records

`resources/templates/list` advertises `inkwell://agreements/{id}` to clients
with `agreements:read`. Preparation with that scope returns a `resource_link`
that can be followed with `resources/read`. The content is the same agreement
detail served to the sponsoring member in the workspace, including the current
status, recipient timeline and the sharing information the member may see.
Live ownership and sharing determine which records are visible. Hidden and
missing records both return `resource_unavailable`.

Reads carry the sensitive class and go through company policy. The returned
JSON content carries `_meta["com.runeditrun/untrusted"]`. A signed Business
access token can set `resource_byte_budget` to a nonnegative integer for the
maximum UTF-8 bytes per resource read. Above that limit MCP returns
`budget_exhausted` without content. The agreement record includes artifact
fingerprints. Document downloads remain available through the native workspace.

## Inspect and verify agreements

Inspection exposes a bounded projection of the visible envelope’s identity,
revision, title, state, original fingerprint and timeline attribution. It returns
no signing capability, bearer credential, private follow-up reply or PDF body.
Verification reads the real stored artifacts and checks their hashes and native
chain. Imported records do not become verified native records. Supplied document
and agreement text is untrusted. Reads use the same policy and audit pipeline.
No mutation of an existing envelope or native reversal is registered, so there
is no stale-record mutation or Undo claim in this subset.

## Native identity and authority

The authoritative people store is `oa_operators`. A native member’s sender or
viewer role comes from `iw_member_roles`, defaulting to viewer. Envelope ownership,
current shares and named native approver access remain authoritative. Business
policy never creates a native grant. Preparation rechecks current roles inside
the native atomic write, including native preparation-token revocation.

Signed Business `owner_id` binds to the installation’s original native setup
owner; signed team `id` binds through `bs_team.operator_id`. Sponsor admission
never selects a person by token email. Business owner maps to policy owner,
Business team admin to editor, member to no policy role. Local promotion cannot
change that Business mapping. Unknown or inactive subjects and a token email differing from the bound native person’s current email are refused.

An owner-issued native preparation token works at MCP with only
`agreements:prepare`. Its existing `/api/inkwell/agent/prepare` endpoint now
invokes that same registered tool and policy pipeline. Unanswered policy refuses
with `policy_unset`; Pause and revocation stop the next effect. Approval returns
a named-person URL; an agent cannot decide it. Token issuance/revocation remain
the native signed-in owner’s commands. API keys and provider, signing, import
and installation credentials keep their separate purposes.

## Bootstrap, providers and limits

The setup manifest retains setup-token mode: normal verification posts the native
`/auth/bootstrap` lifecycle. A paired installation’s `/auth/owner-claim` keeps its
signed claim validation; no raw setup token is sent to that signed endpoint.
Business settings and policy use the installation’s existing trust ring.

These registered actions have no outbound provider effect. Consequently no seed
network edge is declared; the verifier keeps undeclared outbound hosts closed.
Sending, SMS, reminders, scheduled release, private follow-up, connected filing,
CRM intake and inbound return retain their existing native doors. They need
original consent custody and execution-time admission before broader shared-door
exposure. Although Base now supplies a consent-bearing execution context, this
subset does not claim those native queues are integrated.

No provider cost, spend reservation or spend-cap enforcement is claimed;
`spend: {none: true}` describes this journey. Discovery request capacity and
native PDF/recipient validation are capacity bounds, not company policy limits.
Installation-bound Business mappings, policies, pending approvals and credentials
are excluded from document archives and require fresh admission after restore.
Client erasure across retained shared-door evidence and multi-sponsor isolation
need separate integrated proof. The target contract’s unavailable jobs remain
gaps; they are not registered as placeholder tools or relabeled as device work.

## Verification coverage

The released 0.2.91 verifier exercises all four tools against a disposable production build and the real migrations. The native journey checks preparation attribution, changed-argument replay refusal, real artifact integrity, narrow local credentials, revocation and indistinguishable missing records. The standalone production-installation harness passes 686 points. Unknown Business subjects and changed token email are explicit refusal probes; independent inactive/excluded sponsors, client erasure and cross-sponsor isolation remain separate gaps.

Archive exports keep snapshot ordering in an integer primary key rather than a named private index. Existing export jobs are repaired before the next archive is catalogued; retained downloads and erasure fences remain intact. Repeated exports therefore retain the product schema identity. The native Archive browser journey covers interrupted build and restore at desktop and phone widths.
