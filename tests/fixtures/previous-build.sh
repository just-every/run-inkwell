set -euo pipefail
source_dir=$(mktemp -d)
trap 'rm -rf -- "$source_dir"' EXIT
output=$PWD/tests/fixtures/$1.json.gz
git -C "$source_dir" init -q
git -C "$source_dir" fetch --quiet --depth=1 https://github.com/just-every/run-inkwell.git "$2"
git -C "$source_dir" checkout --quiet --detach FETCH_HEAD
test "$(git -C "$source_dir" rev-parse HEAD)" = "$2"
cp tests/fixtures/export-previous.mjs "$source_dir/export-previous.mjs"
cd "$source_dir"
pnpm install --frozen-lockfile
pnpm run deps
pnpm run build
node export-previous.mjs "$output"
cd - >/dev/null
node tests/fixtures/restore-previous.mjs "$1" "$source_dir"
