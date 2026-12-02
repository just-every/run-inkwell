Put Inkwell on your own Cloudflare account so recipients can reach it from anywhere. A
domain is optional: a `workers.dev` address works.

## Before you deploy

You need:

- A Cloudflare account, with `CLOUDFLARE_ACCOUNT_ID` and an API token in
  `CLOUDFLARE_API_TOKEN`.
- For email delivery, configure a provider (Resend by default), supply its `MAIL_API_KEY`,
  and set `vars.MAIL_FROM` in `deploy.json` to a verified sender address.

Keep private values out of the repository. Pass them through your shell's secret store or a
private environment file with `rer deploy --env-file`.

## Deploy

```sh
rer dev --stop
rer deploy --dry-run
rer deploy
```

The dry run builds and checks everything without contacting Cloudflare. The real deploy
creates the Worker and its D1 database, applies the database migrations and checks that the
new installation answers. It prints the installation's address and how to claim it as the
owner.

For a Business without email delivery, set `MAIL_PROVIDER=none` for the dry run and the real
deploy. Leave the sender and mail API key unset. After deployment, run `rer signin` from the
same checkout with the deployment's Cloudflare credentials. Open the one-time link it prints
and finish setup. Owners can prepare envelopes and share private signing links with verification
codes separately. Email sign-in, invitations, reminders and completed copies require mail.

## After deploying

Open the address, claim the owner, sign in and finish setup. Then send yourself a test
envelope to check that invitations and codes arrive from your mail provider.

To see each message's delivery on the envelope (delivered, opened, bounced), point your
provider's delivery webhook at `https://<your address>/api/inkwell/mail/events` and store its
signing key as the Worker secret `MAIL_WEBHOOK_KEY`: Resend's `whsec_…` signing secret, or
SendGrid's signed event webhook public key. Without it, messages show as sent with delivery
events not set up. Cloudflare Email reports no delivery events, so its messages always show as
sent with no delivery confirmation from the provider.

For signer follow-up replies, configure a Resend receiving domain and its MX records,
set Worker variable `MAIL_INBOUND_DOMAIN` to that domain, and store separate Worker
secrets `MAIL_INBOUND_SECRET` (the receiving webhook's Svix signing secret) and
`MAIL_INBOUND_API_KEY` (a Resend key with receiving-email access). Point the
`email.received` webhook at `/api/inkwell/mail/replies`. These secrets are separate
from outbound delivery events. The envelope's Follow-up panel reports whether the
three bindings are present; this is configuration readiness, not DNS verification
or a claim of mailbox delivery. Replies to invitations sent before follow-up was
enabled cannot be read. Sender-approved follow-up uses fixed messages and the
installation's ordinary outbound mail adapter; no model processes reply text.

### SMS verification

For SMS codes and sender-selected SMS resends, configure `TWILIO_ACCOUNT_SID`,
`TWILIO_AUTH_TOKEN` and `TWILIO_FROM` in the installation's Worker secrets. Use the
buyer's Twilio account and a registered sender with permission to message the
recipient's US mobile number. These settings are installation state and stay out
of archives. Choose **SMS code** per recipient or template role and enter the
recipient's mobile number when preparing the envelope. Codes expire after ten
minutes, allow five attempts, and requests are spaced by a minute.

To accept replies to explicitly granted SMS follow-up, configure the sender's
incoming-message webhook to POST form data to
`https://<your-installation>/api/inkwell/sms/replies`. Inkwell verifies Twilio's
signature against its configured origin, account and sender, rejects replays,
and requires the reply code included in the follow-up message. Replies remain
private envelope custody. Selecting SMS in a follow-up grant binds the current
saved numbers; correcting a number requires a new grant. Provider acceptance is
shown separately from delivery confirmation; an uncertain send is never retried
automatically.


## Word conversion

The [installation-owned LibreOffice converter](https://github.com/just-every/run-inkwell/blob/9b75f1f7c2daf68bd5e2c506c327f493f31a892c/integrations/word-converter/README.md)
supports both Word uploads and Word templates. Configure its HTTPS endpoint in
`WORD_CONVERTER_URL` and its bearer credential in `WORD_CONVERTER_TOKEN`.

Word templates also support an installation-owned [Gotenberg](https://gotenberg.dev/)
service with its LibreOffice routes enabled. For this setup, configure these
private Worker bindings without `WORD_CONVERTER_TOKEN`.

- `WORD_CONVERTER_URL` is the HTTPS origin of the service. For local testing,
  the Worker also accepts an HTTP loopback origin in the private `.dev.vars` file.
- `WORD_CONVERTER_AUTH` is the base64 encoding of the converter's Basic auth
  username and password joined by a colon. Enable Gotenberg's
  `API_ENABLE_BASIC_AUTH` setting and provision its credentials privately.

Inkwell sends the merged DOCX as the `files` part of a request to
`/forms/libreoffice/convert` and expects a PDF. Run the service in an isolated
container with outbound network access denied and request logging that excludes
document bodies and authorization headers. Keep its endpoint restricted to
your installation. Apply deployment settings in the owner account.

## Chest

Supply the optional Chest bindings in your private deployment environment.
See [Chest configuration](https://github.com/just-every/run-inkwell/blob/9b75f1f7c2daf68bd5e2c506c327f493f31a892c/RUN-LOCALLY.md#chest) for the source and filing
grants and the folder access each one requires.
