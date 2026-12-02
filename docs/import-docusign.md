# Move in from Docusign eSignature

An agent working with the installation owner's session can preview and apply a saved
Docusign account snapshot. Inkwell reads the file locally and creates no invitations,
signing links, mail jobs or provider requests. Save a restore point before loading
into an existing installation.

**Landing status — hold for the provider-export move-in.** The command accepts the
Inkwell bundle described below. A local review submitted a representative Docusign
document archive ZIP and an unwrapped user-list response directly to the command.
Both received HTTP 400. The timed rehearsal starts after an agent collects and
packages the responses. Docusign documents its ZIP download under the `archive`
document ID. [Docusign document downloads](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/envelopedocuments/get/)

## Prepare the export

The file contains saved **Docusign eSignature REST API v2.1 responses**. Docusign
serves the listing, detail and PDF responses separately. The outer JSON object and
the `byEnvelope` and `pdfs` indexes package those responses for Inkwell. Use the same
canonical Docusign account GUID for every batch. Collect the account data under
your existing read authorization and omit HTTP authorization headers.

| File key | Saved response |
| --- | --- |
| `format` | Use `docusign-esign-rest-v2.1`. |
| `accountId` | The Docusign account GUID. |
| `userPages` | Ordered [Users: list](https://developers.docusign.com/docs/esign-rest-api/reference/users/users/list/) responses with `additional_info=true` to collect each user's status and permission profile name. Fetch the user's detail separately if the listing omits the profile, and include that profile name in its row. |
| `envelopePages` | [Envelopes: listStatusChanges](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/envelopes/liststatuschanges/) responses, including every page for each source search window. |
| `deletedFolderPages` | Optional [Folders: listItems](https://developers.docusign.com/docs/esign-rest-api/reference/folders/folders/listitems/) responses for the source Deleted folder. Supply the responses holding the `envelopes` array. |
| `byEnvelope` | Object keyed by `envelopeId`, holding the responses below. |

| Key under each envelope ID | Saved response |
| --- | --- |
| `envelope` | [Envelopes: get](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/envelopes/get/). |
| `recipients` | [EnvelopeRecipients: list](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/enveloperecipients/list/). Request `include_tabs=true` to retain the recipient tab data in this response. |
| `documents` | [EnvelopeDocuments: list](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/envelopedocuments/list/). |
| `pdfs` | Object keyed by document ID, with each [EnvelopeDocuments: get](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/envelopedocuments/get/) response body encoded as base64. Use the individual files and the separate `certificate` download for completed envelopes. |
| `auditEvents` | [Envelopes: listAuditEvents](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/envelopes/listauditevents/). |
| `customFields` | [EnvelopeCustomFields: list](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/envelopecustomfields/list/), if exported. |
| `attachments` | [EnvelopeAttachments: list](https://developers.docusign.com/docs/esign-rest-api/reference/envelopes/envelopeattachments/list/), if exported. Include signer-uploaded PDFs through `documents` and `pdfs` when the document list includes them. |

The synthetic [account fixture](../tests/fixtures/docusign/account.json) has 48
source user rows and 128 envelope rows. The data is invented and the PDFs contain
synthetic content. The file limit is 8 MiB, with at most 250 user rows and 250
envelope rows per upload. For larger exports, package complete searches or smaller
independent snapshots with the users referenced by those envelopes.

## Preview and apply

Save the owner session's HTTP Cookie header value privately in a file with mode
0600. Pass the path to the agent script. Keep the receipt with the move-in evidence.

```sh
node scripts/import-docusign.mjs --base "$APP_URL" --cookie-file "$OWNER_COOKIE_FILE" --export "$EXPORT_FILE"
node scripts/import-docusign.mjs --base "$APP_URL" --cookie-file "$OWNER_COOKIE_FILE" --export "$EXPORT_FILE" --apply "$PREVIEW_FINGERPRINT"
```

The equivalent API is `POST /api/inkwell/docusign-import/preview` and
`POST /api/inkwell/docusign-import/apply`. Send the file as the JSON request body
with the installation's exact `Origin`, an active owner session, and
`Content-Type: application/json`. On apply, include the preview fingerprint in
`X-Import-Fingerprint`. Preview writes no records. Apply commits the accounts,
evidence and deduplication checkpoints together. Replay returns the same receipt
and creates no duplicates. If the file or destination mapping changes, preview
again to review the new result.

## Where the records go

- Active DS Senders become active Inkwell senders, and active DS Admins become
  active Inkwell admins. An existing active owner can match a DS Admin by email.
  Matching leaves the local name and role intact. Accounts with changed roles,
  unsupported profiles, restricted logins, conflicting directory entries, closed
  accounts and pending activations are reported. A removed destination account
  stays removed on replay. The receipt names unmapped user fields, including
  source preferences.
  Workspace members use the installation's existing sign-in method. Docusign
  passwords, permissions beyond the two profile mappings, and identity links are
  installation-specific.
- Completed, declined and voided agreements appear under **Envelopes → Imported**.
  Ownership maps to the active source sender by user ID and matching email.
  Owners and admins retain their normal Inkwell access. Senders see their own
  records. The importer checks account and envelope identifiers on the supplied responses.
  Agreements with inconsistent provenance or unmapped senders stay out. Historical recipients are
  evidence. They receive no workspace membership or replacement signing link.
- The record keeps its original subject, message, sender, status, timestamps,
  ordered recipient details, document listing, custom fields and audit events.
  It retains each PDF and the completion certificate byte for byte. The
  envelope detail shows provider evidence and offers the PDF downloads,
  Docusign audit JSON and full record custody. Inkwell verifies storage
  fingerprints and its import event. Docusign remains the source of the
  historical signing evidence.
- The receipt gives input, carried and reported-not-carried counts per entity
  and a source ID and reason for every skipped row. Common examples are duplicate
  listings, deleted, purge-queued, purged or still-live envelopes, documents without PDF bytes,
  developer attachments without transferable access rules, or a parent envelope
  that could not move. Source signing links and access secrets are omitted and
  appear as field names in the receipt notes when present. Private developer
  attachments are counted and excluded even when embedded in the envelope.
  The receipt identifies optional response sets advertised by URI but missing
  from the file. Their source counts are unknown. Recipients keep using
  Docusign for in-flight signing and historical customer portal access until the
  owner arranges cutover.
- This door covers terminal envelope evidence and the active team. Live account
  synchronization, templates, contacts, signing groups, account settings and
  incumbent sharing rules remain outside the file format.
