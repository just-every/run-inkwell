# Inkwell setup adapter

From the checkout root, use `rer dev` for a review or `rer install` followed
by `rer setup` for a named owner. To start from another directory, use
`npx -y @runeditrun/rer dev just-every/run-inkwell`. See
[RUN-LOCALLY.md](RUN-LOCALLY.md) for the workflow and
[SEED-COMMAND-CONTRACT.md](SEED-COMMAND-CONTRACT.md) for flags and exits.

Open **Move in** in the owner workspace to preview and approve a
[supported CSV or archive, or an API import](docs/move-in.md). Review the
rejected records and unmapped items, then apply that exact plan. Reconcile
the result against native data. Use **Undo** from the import history if needed.
Use **Archive** for an Inkwell backup and follow the
[backup and restore guide](docs/backup-and-restore.md). The onboarding package
supplies the shared lifecycle used by the command adapter.

## Edition-owned inputs

The foundation edition owns:

- `rer-setup.json`, the single source of setup fields, groups, defaults,
  managed secrets and ordered setup steps;
- `scripts/installer/local.mjs`, the declarative adapter for actual build,
  migration, start, health, owner, sign-in, deployment and portability behavior;
- `scripts/installer/ui/seed.mjs` and its background artwork, which describe
  the product presentation for setup surfaces;
- `src/branding.json`, which stores the app's actual name and color;
- `src/first-run.json`, which declares public content for the company's signing guide.

The manifest declares branding, owner and mail inputs and an optional identity
provider. For branded local setup, pass `APP_NAME`, `PRIMARY_COLOR` (a hex
colour), `OWNER_EMAIL` and `MAIL_PROVIDER` set to `development` in a
mode-0600 JSON file under the checkout's ignored `.seed/` directory. Run
`rer setup --answers PATH --non-interactive`. Local setup generates its
managed secret values. The branding
hook saves the name and colour to `src/branding.json` before building and preserves its optional signing label. That file
is tracked. To keep the seed defaults in a shared branch, run branded setup in
a separate checkout and keep its branding diff there. Follow the
[adaptation guide](docs/adapt-inkwell.md) for the workspace and recipient surfaces.

With rer 0.2.190, `rer setup --answers PATH --non-interactive` also accepts
`company.name`, `company.about` and `company.email`. Use the public company
name, an optional introduction for recipients and an optional public support
mailbox. Setup writes the signing guide inputs to `src/first-run.json`. The
guide at `/` is available once the owner is claimed. Publish only approved
company details in that file. Keep the answers file private.

The adapter exports `install` and `commandAdapter`. The command adapter points
to the same root manifest and declares the real internal targets: build,
migrations, Vite development, production preview, verification, owner-account
deployment and local portability. Keep internal targets distinct from public
RER aliases to avoid recursive calls.

## Lifecycle and safety

RER validates answers before effects. Setup preserves an existing owner, data
and exact private settings on reruns; it does not create a second owner or
rotate secrets. It performs the real build and local migrations, prepares the
first owner through operator-auth.
The temporary local Worker stops before setup exits. Local tooling proves
installation ownership using the session secret, without sending mail.
Development and demo mail is silently suppressed.

The shared adapter lifecycle captures declared child commands, redacts
credential values from output and private logs, stops owned descendants on
failure or cancellation, and restores private settings after build. Adapter
hooks must use the shared command store for child work, report the actual
health endpoint, and preserve process cleanup. Never pass secrets as command
arguments, print generated values, or add sample providers or mock runtime
fallbacks.

Canonical local durable data is `.wrangler/state`; private settings and
installer records remain outside source control. State selection rejects
symlinks, unsafe overlap and ambiguous prior state. Preserve unclear bytes and
require explicit recovery. The declared portability policy verifies archives and restores them atomically
into an empty destination.
Every first-party seed verifies a complete local export/import/export round
trip across supported resources. Remote transfer requires complete resource
coverage; unsupported targets fail visibly.

Preserve applied migration history. Make schema changes with forward
migrations and verify transition and recovery for existing data. The edition
owns its real resource names, migration choices, auth behavior, data policy
and deployment inputs. Keep authorization in every private server handler and
keep server-only secrets out of client bundles.

For command flags, reset inventory, transfer exclusions, account credentials,
managed foreground server lifecycle, and verification boundaries, follow
`RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md`. Local checks do not prove
provider delivery or hosted acceptance.
