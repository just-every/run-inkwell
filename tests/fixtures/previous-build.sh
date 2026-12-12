set -euo pipefail
test "$GITHUB_REF" = refs/heads/sd/12326-inkwell
previous=$(mktemp -d)
trap 'rm -rf -- "$previous"' EXIT
if test "$1" = hubspot; then
  revision=229b661d2de983a42f05238d2d37c917577e906a
else
  revision=c33549fddd2353192ef1ef2968d7e87d896e8bc9
fi
git -C "$previous" init -q
git -C "$previous" fetch --quiet --depth=1 https://github.com/just-every/run-inkwell.git "$revision"
git -C "$previous" checkout --quiet --detach FETCH_HEAD
test "$(git -C "$previous" rev-parse HEAD)" = "$revision"
(cd "$previous" && pnpm install --frozen-lockfile && pnpm run deps)
node tests/fixtures/child.mjs "$previous"
pnpm run build
pnpm exec playwright install chromium
status=0
node tests/fixtures/upgrade-worker.mjs "$1" "$previous" || status=$?
node tests/fixtures/restore-previous.mjs "$1" "$previous"
exit "$status"
