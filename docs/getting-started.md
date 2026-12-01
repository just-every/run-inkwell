Run Inkwell on your own computer with one line. It is free and needs no account anywhere.

Copy this line into a terminal and press Enter:

```sh
{{startLine}}
```

It installs `rer`, the Run Edit Run command, for you alone, then clones Inkwell into `run-inkwell`, installs
everything, makes you the owner and starts it. Already have Node 22 or later?
`{{runAlternative}}` does the same. To start it again later, run the same line from the same folder, or
`cd run-inkwell && rer dev`.

## What you need

macOS, Linux or Windows with WSL2. {{runRequirements}}

The first start installs dependencies, builds Inkwell and creates its local database, so
it can take a few minutes. When it is ready, `rer dev` prints two lines:

- `RER_READY`: the address Inkwell is running at.
- `RER_OPEN`: a private link that opens Inkwell signed in as you, the owner. Treat it like
  a password and do not share it.

## Finish setup

Open the `RER_OPEN` link. Inkwell shows **Finish setup** with your name and email. Check
the confirmation box and choose **Finish setup**; the workspace opens on **Envelopes**.

Until setup is finished, the installation's home page shows **Finish setup**; afterwards it
shows **Sign in**.

## Signing in

`rer dev` prints `RER_OPEN`, a private link that signs you in as the owner on this
computer. Inkwell does not capture mail in a development outbox. When mail is suppressed
locally or no provider is configured, the agreement detail page gives you a private
signing link and verification code after approval; share both privately with the
recipient. See [Send an agreement](/docs/send-an-agreement#approve-and-send).

## Provision members from an identity provider

As the installation owner, open **Settings → SCIM provisioning**. Enable provisioning
and complete email confirmation if prompted. Copy the base URL and the bearer token
to your identity provider. Inkwell shows the token once. Rotating it replaces the
previous token immediately, and disabling provisioning ends access to the SCIM endpoint.

Use `/Users` on that base URL and map `userName` to the member's work email.
The endpoint supports creating and looking up SCIM-managed users, including equality
filters on `userName` and `externalId`. Use SCIM PATCH to set `active` to `false`
when a member leaves. Their existing sessions immediately lose workspace access.
New members start as Viewers and use the installation's usual sign-in flow.
SCIM manages the accounts it creates while they have the Viewer or Sender role.
The account audit log records provisioning changes and the owner’s credential changes.
The document archive lists SCIM credentials and account mappings as installation state to configure again after a restore.

## Stop and start again

```sh
rer dev --stop
```

Run `rer dev` again in the same folder to start where you left off. Your envelopes and
settings stay in the checkout's local data.

Next: [Send an agreement](/docs/send-an-agreement), or [put Inkwell online](/docs/hosting).
