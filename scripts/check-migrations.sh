#!/usr/bin/env bash
# Fail if a merged migration changed (ADR-0015):
# - every .sql file is listed in migrations/SHA256SUMS and matches its hash;
# - every migration is as it was when it first reached main. A change that gets
#   into main by mistake is refused in every later run, until the file is put
#   back. The first versions are the files of the commit that added SHA256SUMS
#   (v0.1.0), and after that each file as the commit of main that added it;
# - a new migration sorts after those on main, since wrangler applies them in
#   name order. This is checked before the merge only.
#
# Merge pull requests with a merge or squash commit. With a rebase merge, the
# first commit that adds a migration counts, so a later fix to it in the same
# pull request would be refused on main.
#
# Needs the history of main, so CI checks out with fetch-depth 0.
#
# Usage: scripts/check-migrations.sh
set -euo pipefail
export LC_ALL=C # one sort order everywhere
cd "$(dirname "$0")/.."

die() { echo "check-migrations: $*" >&2; exit 1; }

# A plain `sha256sum -c` only warns about a line it cannot read.
if bad="$(grep -nvE '^[0-9a-f]{64}  [0-9]{4}_[a-z0-9_]+\.sql$' migrations/SHA256SUMS)"; then
  die "not a '<sha256>  000N_name.sql' line of SHA256SUMS: $bad"
fi
(cd migrations && sha256sum -c --quiet --strict SHA256SUMS) || die "a migration does not match SHA256SUMS"
diff <(cd migrations && ls -1 ./*.sql | sed 's#^\./##') <(awk '{print $2}' migrations/SHA256SUMS | sort) \
  || die "every migration must be listed in SHA256SUMS, once"

[ "$(git rev-parse --is-shallow-repository)" = false ] || die "a shallow clone cannot show what changed"
main="$(git merge-base origin/main HEAD)" || die "no common commit with origin/main"

# `<commit> <file>`: where each migration of main first appeared. First parents
# only, so a pull request counts as its merge.
start="$(git log --first-parent --reverse --diff-filter=A --format=%H "$main" -- migrations/SHA256SUMS | sed -n 1p)"
[ -n "$start" ] || die "migrations/SHA256SUMS is not on main"
first="$(git ls-tree --name-only "$start" migrations/ | sed -n "s#.*\.sql\$#$start &#p")"
# --no-renames: a renamed migration is a new one, and the old one is gone.
added="$(git log --first-parent --reverse --no-renames --diff-filter=A --format=@%H --name-only \
  "$start..$main" -- 'migrations/*.sql' | awk '/^@/ { c = substr($0, 2); next } NF { print c, $0 }')"
merged="$(printf '%s\n%s\n' "$first" "$added" | awk 'NF && !seen[$2]++')"

while read -r commit f; do
  if [ ! -f "$f" ] || [ "$(git hash-object "$f")" != "$(git rev-parse "$commit:$f")" ]; then
    die "$f is not as it was merged in $(git rev-parse --short "$commit"): put it back, and add a new migration instead (ADR-0015)"
  fi
done <<<"$merged"

names="$(awk '{print $2}' <<<"$merged" | sort)"
last="$(tail -1 <<<"$names")"
for f in migrations/*.sql; do
  if ! grep -qxF -- "$f" <<<"$names" && [[ ! "$f" > "$last" ]]; then
    die "$f is new, but sorts before $last, which databases may already have: give it the next number"
  fi
done
echo "check-migrations: $(wc -l < migrations/SHA256SUMS) migrations, the $(wc -l <<<"$names") on main as first merged"
