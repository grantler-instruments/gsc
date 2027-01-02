#!/usr/bin/env bash
# Keep only the newest KEEP builds of each asset type on a rolling release.
#
# tauri-action replaces an existing asset only if it finds it on the first page
# of the release's asset list (30 entries). Once old builds push the unversioned
# updater files (e.g. Grantler.Stage.Control_aarch64.app.tar.gz) off that page,
# the upload fails with "already_exists".
#
# Usage: RELEASE_TAG=experimental [KEEP=2] [DRY_RUN=1] prune-release-assets.sh
# Needs GH_TOKEN and GITHUB_REPOSITORY (both set in Actions).
set -euo pipefail

: "${RELEASE_TAG:?set RELEASE_TAG}"
: "${GITHUB_REPOSITORY:?set GITHUB_REPOSITORY}"
KEEP="${KEEP:-2}"

release_id=$(gh api "repos/$GITHUB_REPOSITORY/releases/tags/$RELEASE_TAG" --jq .id)

# id <TAB> created_at <TAB> name, newest first.
assets=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases/$release_id/assets?per_page=100" \
  --jq '.[] | [.id, .created_at, .name] | @tsv' | sort -t$'\t' -k2,2r)

# Asset type = name with its version (0.1.22-experimental.27, 0.1.22-27, 0.0.14-0b1515a) removed.
to_delete=$(printf '%s\n' "$assets" | awk -F'\t' -v keep="$KEEP" '
  NF == 3 {
    kind = $3
    sub(/[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z]+)?([.-][0-9A-Za-z]+)?/, "<V>", kind)
    if (++seen[kind] > keep) print $1 "\t" $3
  }')

total=$(printf '%s\n' "$assets" | grep -c . || true)
count=$(printf '%s\n' "$to_delete" | grep -c . || true)
echo "$RELEASE_TAG: $total assets, deleting $count (keeping $KEEP per type)"

[ "$count" -eq 0 ] && exit 0
while IFS=$'\t' read -r id name; do
  echo "  delete $name"
  if [ -z "${DRY_RUN:-}" ]; then
    gh api -X DELETE "repos/$GITHUB_REPOSITORY/releases/assets/$id" >/dev/null
  fi
done <<<"$to_delete"
