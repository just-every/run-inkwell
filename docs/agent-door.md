Inkwell uses Base’s shared door through its production Worker at `/mcp`,
`/api/rer/agent-policy`, `/agents` and the native person approval and audit doors.
MCP versions 2026-07-28 and 2025-11-25 use one registry. Inkwell pins
`@runeditrun/rer@0.2.190` with Base `125433419f539aba1f49128403c7529ee4e62c25`.
An anonymous `POST /mcp` receives 401 and a Bearer resource-metadata challenge.
Use a current credential to discover the declared tools with `tools/list`.

The declared subset is tools, resources, events, subscriptions, policy, pause, audit and idempotency.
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
with `agreements:read`. Preparation returns a `resource_link` to the draft
when the current credential has that scope, including on retry. The content
is the same agreement detail served to the sponsoring member in the workspace,
including the status, recipient timeline and sharing information they may see.
Live ownership and sharing determine which records are visible. Hidden and
missing records both return `resource_unavailable`.

Reads carry the sensitive class and go through company policy. The returned
JSON content carries `_meta["com.runeditrun/untrusted"]`. A signed Business
access token can set `resource_byte_budget` to a nonnegative integer for the
maximum UTF-8 bytes per resource read. Above that limit MCP returns
`budget_exhausted` without content. A read resumed after human approval
requires the original consent and obeys both the original and current token
limits. The server keeps the approval receipt and reads the agreement again
when the client resumes. The agreement record includes artifact fingerprints.
Document downloads remain available through the native workspace.

## Inspect and verify agreements

Inspection exposes a bounded projection of the visible envelope’s identity,
revision, title, state, original fingerprint and timeline attribution. It returns
no signing capability, bearer credential, private follow-up reply or PDF body.
Verification reads the real stored artifacts and checks their hashes and native
chain. Imported records do not become verified native records. Supplied document
and agreement text is untrusted. Reads use the same policy and audit pipeline.
No mutation of an existing envelope or native reversal is registered, so there
is no stale-record mutation or Undo claim in this subset.

## Follow an agreement

Use a Business agent credential with `agreements:read` and `events:read`.
Get a visible agreement ID from `inkwell.workspace.snapshot`, or use the
`inkwell://agreement/{id}` resource link returned by inspection. The resource
returns the agreement ID, current status and revision.

1. POST a `subscriptions/listen` request to `/mcp`. Send the Business bearer
   credential, `Content-Type: application/json`, `Accept: text/event-stream`,
   `MCP-Protocol-Version: 2026-07-28` and `Mcp-Method: subscriptions/listen`.
   Use the body below and substitute your agreement ID. The acknowledgement
   lists the accepted URIs.
2. On `notifications/resources/updated`, read the event ID from
   `params._meta["com.runeditrun/eventId"]`. Call `inkwell.events.list` with
   `{"after":"<last-processed-id>","limit":100}` as the tool arguments to
   retrieve the saved changes in order. Omit `after` for an initial read.
3. Process events by ID and persist the returned `cursor` after processing a
   page. Reopen the subscription and replay from that cursor after a
   disconnect. Continue paging while a full page is returned.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "subscriptions/listen",
  "params": {
    "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
    "notifications": { "resourceSubscriptions": ["inkwell://agreement/<agreement-id>"] }
  }
}
```

Agreement events are `agreement.created`, `agreement.updated` and
`agreement.status_changed`. They carry the URI, revision, current status,
event time and attribution. Transitions also carry the previous status.
Both delivery paths check the sponsor’s current role and agreement grants.
The feed starts capturing changes when this version is installed.

The feed and its cursors belong to the source installation. An archive carries
the agreement and its record audit trail. After a restore, read the current
agreement status and start a new replay without `after`. An unavailable cursor
returns `event_cursor_unavailable`.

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
Restored installations require fresh admission. Archives carry the value-free
policy and roster retirement digests. Installation-bound Business mappings,
policies, replay custody, pending approvals and credentials stay local.
Completed agent replay claims expire after 30 days.
Client erasure across retained shared-door evidence and multi-sponsor isolation
need separate integrated proof. The target contract’s unavailable jobs remain
gaps; they are not registered as placeholder tools or relabeled as device work.

## Verification coverage

The verifier exercises all five tools and the agreement resources against a disposable production build with real migrations. The native journeys check draft links, detail parity for an owner and a shared sender, byte limits, preparation attribution, changed-argument replay refusal, real artifact integrity and scope and revocation refusals.

The native Agent Door journey checks preparation attribution, changed-argument replay refusal, real artifact integrity, narrow local credentials, revocation and indistinguishable missing records. Unknown Business subjects and changed token email are explicit refusal probes. Independent inactive or excluded sponsors and cross-sponsor isolation remain separate gaps.

The public-door journey in `tests/agent-events.test.mjs` uses the app’s native commands and live MCP requests to check delivery within ten seconds, ordered replay and loss of access. Signed webhooks and the full set of decision-event payloads remain open.

Archive exports keep snapshot ordering in an integer primary key rather than a named private index. Existing export jobs are repaired before the next archive is catalogued; retained downloads and erasure fences remain intact. Repeated exports therefore retain the product schema identity. The native Archive browser journey covers interrupted build and restore at desktop and phone widths.
