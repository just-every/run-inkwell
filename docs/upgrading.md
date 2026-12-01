Keep a Git remote named `upstream` pointing at the seed and record the upstream
tag or commit your company started from. Use the release's tag for a planned
update. Read `CHANGELOG.md` and `RELEASE.json` at that tag for the migration
list, breaking changes and agent update instructions.

## Rehearse on a separate branch and installation

From your company checkout with a clean working tree:

```sh
# Add this remote once, if it is missing.
git remote add upstream https://github.com/just-every/run-inkwell.git
git fetch upstream tag v0.1.1
git switch -c upgrade/inkwell-0.1.1
git merge --no-commit --no-ff v0.1.1
```

Replace the example release and branch with the one you plan to adopt. A
separate worktree also works and gives you an independent local data directory.
Use `git merge --abort` if you need to stop a merge before committing.

- Business-owned recipes in `examples/<business-slug>/` merge independently of
  release metadata. Database settings and templates do not participate in Git
  merges. Keep a private record of installation settings so you can reapply them
  on a fresh restore.
- Local branded setup writes the tracked `src/branding.json`. Keep the desired
  name and colour in your business's recipe. Review upstream edits to that file
  and reapply your values in the rehearsal checkout. Keep company-specific
  edits that must touch shared files in their own commits.
- Retain upstream tool pins and release metadata together. If both sides edited
  a generated file such as `sources.lock.json`, resolve its source inputs
  first, then regenerate it and check it with the edition-authoring CLI from
  the installed, pinned `@runeditrun/rer` package.

  ```sh
  rer install
  node node_modules/@runeditrun/rer/edition-authoring/cli.mjs lock
  node node_modules/@runeditrun/rer/edition-authoring/cli.mjs check
  ```

- Preserve the `signatures/inkwell` project ID and the names and bytes of every
  migration already applied to your installation. Resolve overlapping new
  migrations before applying either version. Do not change an applied migration
  to make Git happy.

In the Northwind rehearsal, merging `v0.1.0` to `v0.1.1` kept the example
files and saved branding and merged the generated lock cleanly. This release
changed no migrations. A separate rehearsal that also changed the seed's
`package.json` version on the business side conflicted on that line. Keep
company recipe versions in business-owned files.

## Prove recovery before updating the installation

Pause writes and scheduled work before taking the final backup. Keep the old
revision, a restorable archive, the newest erasure journal and the private
installation settings. Follow [backup and restore](/docs/backup-and-restore) to
restore custody into a fresh checkout of the candidate, then complete owner
setup and reapply the business settings. If it rejects the archive because of
schema or migration compatibility, first restore into a fresh checkout of the
source release. Stop that app, merge the candidate in that rehearsal checkout
and run setup with the saved owner to apply its forward migrations.

Test one known record's hashes, a new draft from your template, and a second
person's actual role. With dev stopped, regenerate and check the source lock
again if setup rewrote `src/branding.json` or you changed any other tracked
recipe files. Then run `rer verify` in the candidate.
Review the staged merge, stage any conflict resolutions and regenerated lock,
then commit the merge.

For an existing local checkout, stop dev, take the backup and run
`rer setup --owner-email <saved-owner-email>` on the merged revision to build
and apply forward migrations, then `rer dev`. Keep the saved owner and origin.
If recovery is needed after a migration, restore the pre-update archive into
an empty installation at the previous revision. Switching Git revisions
does not reverse database migrations. For hosted installations use the site's
own planned change and recovery procedure with the tested revision.
