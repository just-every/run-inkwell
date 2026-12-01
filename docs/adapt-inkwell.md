# Adapt Inkwell for your business

Start with [a running checkout](../README.md#clone-and-run). Use a separate
checkout for an example so its branding and local state belong to that copy.
The [Atlas Robotics example](../examples/atlas-robotics/README.md) shows a
warehouse commissioning workflow. The [Harbour & Vine example](../examples/harbour-and-vine/README.md) sets up a two-venue tasting and booking workflow.

## Installation branding

Before first setup, edit `src/branding.json`. Set `name` to the name your
operators and recipients should see and `primaryColor` to a six-digit hex
colour. The optional `signingLabel` replaces the short label in the signing
page header. Setup's `APP_NAME` and `PRIMARY_COLOR` update the same file and
preserve the label. Rebuild the installation after changing the file. This is the default for the installation. Owners and admins can separately assign a signing brand to a template under **Settings → Signing brands** and **Templates → Brand**.

The installed Lobby, sign-in, workspace, recipient page titles and verification
messages use the installation name. The workspace and recipient
wordmarks use the colour. The source mark is in `public/brand/`, and
`public/rer-theme.css` controls the full palette. Set the installed app icons
and manifest separately from the wordmark, and use `MAIL_FROM` for the outbound
email address. Set invitation
wording in the template's **Email subject** and **Message to everyone** fields.

## Envelope metadata

In **New envelope** or **Templates → New template**, open **Custom envelope
fields** and add a name and value. Templates can leave the value blank and
require the sender to fill it when preparing an envelope. Use this for
operational references such as deployment site IDs. For values that need to
appear on the executed PDF, place a signer field on the document.

The envelope list shows populated fields under the title. The top search box
matches field values by substring. In **Envelope metadata filters**, enter a
field name and optionally its exact value to narrow the list. **Export matching
envelopes** uses the same filters and access rules as the list and includes
field names, values and required flags in its `custom_fields` CSV column.

For signed-in operator automation, use `customFields: [{ name, value, required }]`
in `template.save`, `template.use` or `envelope.prepare` via
`POST /api/inkwell/commands`. A template's required fields are checked on the
server. List and export with `GET /api/inkwell/envelopes` and
`GET /api/inkwell/envelopes.csv`, passing the same `q` or
`customField` and `customValue` parameters.

## Default expiry and approvals

An owner or administrator can change **Default expiry (days)** in
**Settings → Envelope defaults**. Set it before creating templates that should
inherit it. Saved envelopes and templates keep their existing values. Use a
template's own expiry for a workflow with a different timetable. **Internal
approval** in Settings or on a template can add a named approver before
sending. Draft preparation and approval remain separate actions.

If you commit source changes in your own adaptation, update the edition source
lock using the command in [AGENTS.md](../AGENTS.md#lander-regenerate) and run its
check before verification.

## Verify the metadata path

Open **Templates → New template** and add a named custom field. To collect its
value per envelope, leave the template value empty and select **Required before
preparing an envelope**. Select **Use** on the saved template, fill the field,
and prepare a draft. **Envelopes** shows populated custom fields beneath each
title. The **Custom field name** and **Custom field value** filters narrow the
list. The main search also matches metadata values. **Export matching envelopes**
uses the same filters and permissions as the list and includes the metadata in
CSV. See the [list and CSV API](api.md).

## Extend the seed

Keep business-specific settings and examples together. Use the existing
template and account settings where they fit. Country-specific calendars,
catalogues of allowed field values, and global metadata policy require product
work. For custom metadata, start with `src/inkwell/envelope-metadata.ts`,
`src/inkwell/search.ts` and `src/ui/envelope-metadata.tsx`. For account defaults, read
`src/inkwell/envelope-defaults.ts` and `src/ui/account-defaults.tsx`.
The installed name and colour flow from `src/branding.json` to `src/identity.ts`.
For a permanent business edition, stage its intentional branding and
[regenerate the edition lock](../AGENTS.md#lander-regenerate) before running
`rer verify`. See [AGENTS.md](../AGENTS.md) for authorization and migrations.
