# Harbour & Vine

Harbour & Vine is a fictional Melbourne wine bar and bottle shop with 18 staff
across Carlton and Fitzroy. Its venue teams send private tasting agreements
from one workspace. They use the **Venue** field to find or export bookings by
site. New booking drafts expire after 14 days so provisional bookings can be
reviewed before the next roster is set.

## Start a local example

Use a fresh checkout of this branch so it has its own owner and database. From the
checkout root, use the [local run guide](../../RUN-LOCALLY.md) if you need to
install RER or recover its pinned tools. Then run:

```sh
(
  set -eu
  rer install
  mkdir -p .seed
  answers="$(mktemp .seed/harbour-and-vine-answers.XXXXXX)"
  trap 'rm -f "$answers"' EXIT
  install -m 600 examples/harbour-and-vine/setup.json "$answers"
  rer setup --answers "$answers" --non-interactive
) && rer dev
```

In a Linux container without a process reaper, wrap setup and dev as described
in the [container instructions](../../RUN-LOCALLY.md#run-in-a-linux-container-without-an-init-process).

Open the private `RER_OPEN` URL, complete first-run setup if prompted, and
open the workspace. Check the Harbour & Vine wordmark and burgundy primary
buttons. The owner mailbox is a synthetic local address. The example makes no
provider calls.

## Configure the booking template

[agreement.json](agreement.json) contains the values below. Sign in as the
owner and save the expiry before creating the template so the template picks
up the account default.

1. Open **Settings → Envelope defaults**. Set **Default expiry (days)** to
   **14** and select **Save envelope defaults**. Existing envelopes and saved
   templates keep their earlier expiry settings.
2. Generate the example PDF with
   `node examples/harbour-and-vine/agreement.mjs .seed/private-tasting-booking.pdf`.
   Open **Templates → New template**, name it **Private tasting booking**, and
   upload the PDF.
3. Name the first role **Booking contact**, then select **Remove** beside the
   second blank role. Place the Booking contact's Signature field below its
   label on the PDF. In **Custom envelope fields**, add **Venue**, leave its
   value empty and select **Required before preparing an envelope**.
4. Under **Message**, copy the subject and message from `agreement.json` into
   **Email subject** and **Message to everyone**. Confirm **Expires after (days)**
   starts at 14, then select **Save template**.
5. Select **Use** next to the template, enter a fictional contact such as
   `ari@example.test`, enter **Carlton** as the venue and select **Prepare to
   send**. Repeat for another contact at **Fitzroy**. The **Venue** field is
   required free text. Use these two spellings consistently.

Both rows show **Venue** under the envelope title. In **Envelopes**, type
**Venue** into **Custom field name** and **Carlton** into **Custom field value**.
Only the Carlton booking should remain. **Export matching envelopes** downloads
a CSV with that booking and its venue. Clearing the filters shows both. To
inspect the customer wording, approve one synthetic draft and read the invitation
in the [local outbox](../../README.md#send-an-agreement).

When restoring this example into another installation, use its own setup
answers and set the 14-day account default there. The archive carries booking
and template settings already saved on each record.

## Run the example check

```sh
node --test examples/harbour-and-vine/check.mjs
```

The check creates temporary databases and exercises the same commands as the
workspace. It verifies that old drafts keep their expiry, new bookings get
14 days, the required venue appears in the list, search and CSV, and the archive
restores the bookings and template with their original settings. The check uses
a test mail edge to verify the customer wording after human approval.
