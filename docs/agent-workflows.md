# Agreement agent workflows

These workflows use native member sessions. Missing-information requests and inbound agreements use the installation's configured outbound mail and authenticated Resend receiving connection. Configure the inbound domain, receiving API key and Svix verification secret through the installation's private settings for those workflows.

## Draft from deal and email

In **Templates**, an owner or admin opens **Approve a template for a deal stage**, enters the deal stage and selects the template version. Approve the stage again after publishing a new version. Senders must have permission to use the template. Stage approvals are installation settings and do not travel in the archive. After restore, an owner or admin must approve stages again. Templates and saved draft evidence travel with the archive. Approval and removal are recorded in the account audit log.

Choose **Draft from deal and email** in **Templates**. Supply a deal reference and the relevant deal data. Add an email reference and relevant excerpts when available. Enter facts as `Label: value`, one per line. For a template role named Client, use `Client name` and `Client email`, with optional `Client title` and `Client entity`. You can use labels such as `role.1.email` to address a role by its position in the template. To prefill a field, use its unique label or `field.<id>`. Title and company fields can also use the recipient's proposed title and entity. Conflicting values are ignored and a missing required recipient must be resolved before preparing. Template defaults and locked values are preserved when no supplied value applies.

Review the unverified proposals and their sources in the envelope, then use **Edit draft** to update them. Changes to a prefilled value or its source are attributed to the sender. Invitations require human approval even when the installation allows autonomous API sending. Enter any required access codes in their own fields and give them to the recipients separately.

Both actions use `POST /api/inkwell/commands` with a member session and a `commandId`. The `template.approve_stage` input accepts `stage`, template `id` and `version`, or `stage` and `revoke: true`. The `template.draft_from_context` input accepts `stage`, `deal` and optional `email`. Each context object contains a `reference` and an `excerpt`. Use `expectedTemplate: { id, version }` to bind the request to the previewed template. Pass required `accessCodes` as an object keyed by the role's one-based position. When approving via `envelope.approve`, pass the reviewed envelope's `expectedVersion`. The draft keeps the selected facts and references in envelope custody.

## Missing information

Open the **Missing information** panel on a draft you can edit. Review the question and the signer's address before approving a title request. For a W-9, enter the address of the person who should answer and approve that question separately. Use **Refresh missing information** to check for replies, then expand a reply to see its sender, email reference and text. The panel flags replies that need review and provides an editor-only download for each received W-9.

Read `GET /api/inkwell/envelopes/{id}/information` as a current editor to inspect missing signer-title fields, the W-9 suggestion, outstanding questions, received sources and private attachments. A W-9 suggestion is not a requirement imposed on every agreement: the editor decides whether to authorize that question.

Call `POST /api/inkwell/information` with the envelope `id`, `kind` of `title` or `w9`, the approved person's `email`, and `approveContact: true`. Supply the draft `version` to bind an approval to the draft shown, as the panel does. A title request also names `fieldId` and must go to that field's current signer. A W-9 request may go to the sender, an explicitly chosen colleague or a recipient. The operation asks one fixed question and claims one delivery attempt before contacting the mail provider. Use Resend Receiving for intake and Resend, SendGrid or Cloudflare for outbound questions. A duplicate outstanding request is refused. An uncertain provider result stays uncertain and is never retried automatically.

Replies enter the existing authenticated mail-reply endpoint. Only the exact approved sender and current capability can answer. Automatic replies leave the question open. A short, single-line title supported by the PDF font and without material-term language becomes a prefill with its authenticated message reference. A W-9 PDF becomes private source custody with a fingerprint and message reference. It is readable through `GET /api/inkwell/envelopes/{id}/information/attachments/{attachment}` by current editors only. It is never automatically added to signer-visible supplemental documents. An ambiguous answer or one mentioning material changes is flagged for human review and does not change agreement terms.

An editor saving a new draft revision, loss of the approver's authority or restoration from an archive closes outstanding reply addresses. The question and its delivery state remain in custody. A current editor can approve a new question for any information still missing.

This first door handles title and W-9 requests. Missing-party discovery, arbitrary missing fields and comparison against CRM entity records remain unimplemented. Current editors can inspect the original answer and apply a separately reviewed correction through native draft editing.

## Inbound agreements

In **Settings → Inbound agreements**, the owner selects an active internal signer with sender authority, names the business signing role, and enters the approved forwarder's exact email address. The owner can separately allow one return per completed agreement to a fixed recipient address. Share the private forwarding address only with the approved forwarder. Revoking the grant closes its address and blocks any unclaimed returns under that grant. Return requires an outbound provider that supports PDF attachments. RER managed mail supports intake notifications. [Configure Resend inbound mail.](deploy.md)

The owner can also read the active configuration with `GET /api/inkwell/inbound-grant` or submit it with `POST /api/inkwell/inbound-grant`. Supply `approve: true`, `role`, `memberId`, `forwarder`, and `allowReturn`. A fixed `returnTo` is required when `allowReturn` is true. Saving a new grant revokes the previous address. Submit `revoke: true` to revoke inbound handling.

A signed, fresh receiving event fetches the actual message and its single PDF attachment from Resend. Exact sender authentication, event replay protection and provider-message deduplication precede persistence. The configured business-role signer receives edit access to one prepared native draft and a content-free notice. They review the proposed signature placement and explicitly authorize sending through Inkwell. The agent never signs or sends a signing invitation during intake. Only the configured role mapping is implemented; there is no inferred organizational authority or connector intake from other agreement platforms.

The envelope's **Forwarded agreement** panel shows who forwarded the email, when it was received, and the configured signing role to current editors. The assigned internal signer confirms eligibility and signs the forwarded PDF. Editors can adjust fields while the original PDF and assigned signer stay fixed. The owner can see the return recipient and use **Return executed copy** after signing. The same action is available through `POST /api/inkwell/inbound-return` with `id`. The recorded grant must still be active and explicitly permit return to its fixed address. Inkwell claims the executed PDF and certificate for return once before attempting delivery. The panel shows the delivery outcome, including when delivery is uncertain. A return with uncertain delivery is never retried automatically.

## Custody and policy boundary

Private replies and source PDFs travel in the administrative document export and whole-installation archive, follow envelope retention and legal holds, and are removed with envelope erasure. Active addresses, grants, replay state and credentials are excluded from archives. Restoring custody grants no inbound or return authority. Account audit projections contain opaque references and outcomes, never reply text or source capabilities. Member or share authority loss permanently suspends the affected standing authority.

New document TAR exports include question IDs and delivery states in `custody.json`. Snapshots created before this change omit those two fields. Use a whole-installation archive, which also preserves those fields, to restore records into Inkwell.

Adopted conservative defaults pending CT review: W-9 source PDFs are private to current envelope editors; inbound authority uses an owner-maintained business-role mapping and an exact approved forwarder; returning the executed copy requires a separate owner action under the live grant. Both agent clauses remain partial while these defaults and the named implementation gaps await review. This is no legal, identity or provider-delivery certification.

## Company-agent boundary

These native workflows do not yet constitute an adopted company-agent MCP
surface. The [shared-door status and consent boundary](agent-door.md) explains
the native people mapping and remaining consent custody and execution-time
admission work for deferred effects. Existing preparation credentials keep their narrow purpose.
