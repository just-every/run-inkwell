# Atlas Robotics commissioning agreements

Atlas Robotics is a fictional 120-person Berlin company that deploys warehouse
robots. Its field team uses the customer's site ID to reconcile commissioning
agreements against the deployment register. A two-week expiry keeps an old
acceptance request from staying open across later commissioning visits.

## Run the example

Use a fresh checkout for a separate local database and owner. Run these
commands from its root to copy the example's branding and start the seed.

```sh
cp examples/atlas-robotics/branding.json src/branding.json
rer dev
```

Open the private `RER_OPEN` link on the same machine and finish setup. The
installer uses the name and colour from the file and keeps its signing label.
The workspace and recipient header show Atlas Robotics in blue. The recipient's
signing page says **Warehouse robot commissioning**.

Configure the workspace with the values in [workspace.json](workspace.json).

1. Open **Settings → Envelope defaults**. Set **Default expiry (days)** to
   **14** and save. Do this before creating the template.
2. Open **Templates → New template**. Enter the sample template title and
   upload a dummy commissioning PDF. Name the first role **Site lead**,
   remove the second role and place a signature field for the site lead.
   Under **Custom envelope fields**, add
   **Deployment site ID**, leave the value blank, and check **Required before
   preparing an envelope**. Fill **Email subject** and **Message to everyone**
   from the example and save the template.
3. Use the template. Supply a synthetic site lead such as
   `site-lead@example.test` and enter `BER-DC07` for the site ID. Choose
   **Prepare to send**. The draft shows the metadata on the **Envelopes** list.
   Open the row for the full detail. The envelope retains the template's
   14-day expiry and uses the ordinary human approval step before sending.
4. Search for `BER-DC07` in the top bar, or fill **Custom field name** and
   **Custom field value** in the list filters. **Export matching envelopes**
   downloads the filtered CSV, with the site ID in `custom_fields`.

Stop with `rer dev --stop`. The source change in this checkout is
`src/branding.json`. The workspace settings and template live in its local
database.

## Rehearse with a synthetic record

With the example branding in place and dev stopped, build the Worker and run
the rehearsal.

```sh
rer build
node examples/atlas-robotics/rehearse.mjs
```

Run with the checkout's pinned Node and Chromium, as described in the
[development guide](../../README.md#develop). The rehearsal starts an isolated
test Worker with a temporary database and a generated one-page PDF. It sets
the expiry in Settings, creates a draft from the saved template, and verifies
the list, search, CSV and expiry. It then approves the draft in the workspace
and completes the branded signing flow on a phone-sized screen using the
local invitation link and code. It sends no mail.
