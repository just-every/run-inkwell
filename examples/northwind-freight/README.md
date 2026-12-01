# Northwind Freight

Northwind Freight is a fictional 60-truck carrier based in Columbus, Ohio. Its
carrier-compliance team collects signed rate confirmations from regional
haulage partners. Dispatch needs a load number to match a signed confirmation
to the trip, and a reminder after one business day to avoid missing pickup.

## Reproduce in a fresh local checkout

Run `rer install`, then run the command below before the first `rer dev`.
The example answers contain reserved addresses and no credentials. Setup
generates the private values. Use a private answers file for a real owner.

```sh
rer setup --answers examples/northwind-freight/local-answers.json --non-interactive
rer dev
```

Open the private owner link and finish setup. Local setup writes the tracked
`src/branding.json` for this checkout. Keep the business values in this recipe
when rehearsing an upgrade. The seed branch ships with its generic identity.
Generate the synthetic PDF with
`node examples/northwind-freight/make-rate-confirmation.mjs` from the checkout
root. It puts the business name and navy accent on the document customers
sign. The following template supplies the customer-facing email wording.

1. Under **Settings → Envelope defaults**, enable **Enable automatic reminders
   by default**. Set the first reminder to **1** business day and repeat every
   **2** business days. Save the defaults before making the template. The
   reminders are copied to new work. With a configured mail provider, they go
   to recipients whose turn is open. Existing drafts and templates retain
   their saved settings.
2. Under **Templates → New template**, upload `exports/northwind-rate-confirmation.pdf`. Add the signer role **Carrier representative** and place
   its signature field. Under **Custom envelope fields**, add a required
   **Load number** with an empty value. This is envelope metadata for dispatch.
   Under **Message**, set **Email subject** to
   **Northwind Freight rate confirmation for signature**. Paste this text into
   **Message to everyone**.

   > Please open the signing link and sign the rate confirmation before pickup. If the load
   > details differ from your dispatch instructions, contact your Northwind
   > Freight dispatcher before signing.

3. Save the template and choose **Use**. Enter **Jamie Parker** and
   `carrier@northwind-freight.example` for the carrier representative, then
   enter load number `OH-260417` and choose **Prepare to send**. Confirm the
   draft inherits the reminder interval.
   Search for the load number in **Envelopes** and open the matching row to
   see **Load number** in its details. Use **Export matching envelopes** to
   download the filtered rows. The value is in the `custom_fields` column.
   Approve the draft when ready. A mail-enabled installation sends the saved
   subject and message. With default development mail, copy the owner’s
   one-time signing link and verification code into a separate signer session
   to review the branded PDF and consent before signing. Use **Create new
   signing link** if you need a replacement.
4. Under **Settings → People**, invite **Casey Reed** at
   `dispatch@northwind-freight.example`. Use the [local dev sign-in steps](../../docs/team-access.md)
   to join as Casey in a separate browser context. Choose **Sender** for
   Casey after joining. Use synthetic documents during this exercise, since
   the initial Viewer can read every native envelope. Share the rate
   confirmation with **Can view**
   access and have Casey find it by load number. Check that Casey cannot
   approve or void it, open the archive, or see an unrelated unshared
   envelope.
5. As owner export the document TAR for an ordinary-files copy and a separate
   installation archive for restore. Restore into a fresh checkout following
   [backup and restore](../../docs/backup-and-restore.md), and compare the
   record and PDF fingerprints. The business template and existing loads
   travel with the archive. Reapply branding and reminder defaults and
   recreate Casey's membership, role and share for new interactive work.

Follow the [upgrade guide](../../docs/upgrading.md) to rehearse a future update.
All business choices use the existing setup, template, defaults and sharing
extensions. The example needs no edits to core behavior.
