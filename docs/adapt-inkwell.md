# Adapt Inkwell for a business

Start with [Clone and run](../README.md#clone-and-run) to see a generic
installation. Use a fresh checkout to try a branded example alongside that
installation. [Harbour & Vine](../examples/harbour-and-vine/README.md) walks
through a working two-venue adaptation with a sample document.

## Pick the extension point

| Change | Where to make it | Scope |
| --- | --- | --- |
| Installation name and colour | Pass `APP_NAME` and `PRIMARY_COLOR` in a private setup answers file. See [setup inputs](../ONBOARDING.md#edition-owned-inputs). | The name appears in the installed lobby, sign-in, workspace and recipient pages and in verification-code email subjects. The colour applies to primary app and recipient buttons and browser chrome. Artwork, installer presentation, PWA assets and the run site design are edition assets. |
| Recipient wording | Set **Email subject** and **Message to everyone** on a template, or on a single new envelope. | These values go into the invitation. Drafts still require approval before sending. |
| Business metadata | Add a **Custom envelope field** to a template, or add one to an individual draft. | Use a required template field for values staff must enter each time. Metadata is visible in the workspace list and detail and included in search and CSV. It is separate from fields placed on the signed PDF. |
| Default signing workflow | An owner or admin opens **Settings → Envelope defaults** and saves the required settings. | New drafts and templates use the new defaults. Existing records keep the values captured when they were created. |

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
