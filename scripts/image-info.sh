#!/usr/bin/env bash
# Looks up a published image in its registry without pulling it, and prints
#
#   <digest> <value of the label>
#
# e.g. "sha256:3f1c... 241d98dc..." (the label value is empty when the image has none).
# The digest is the one the tag points at now; the label is read from that digest, so
# both describe the same image even if the tag moves meanwhile. Use the digest from here
# on (pull, verify and run <image>@<digest>), never the tag again.
#
#   bash scripts/image-info.sh <image>:<tag> <label>
#
# Exit codes: 0 found, 3 no such image or tag, 1 any other problem (no jq, no access,
# unexpected output). Used by action.yml (is the published image the right one?) and
# release.yml (is this version already published?). Needs docker buildx and jq.
set -euo pipefail
ref="${1:?usage: image-info.sh <image>:<tag> <label>}"
label="${2:?usage: image-info.sh <image>:<tag> <label>}"
name="${ref%:*}"

command -v jq > /dev/null || { echo "image-info: jq is not installed" >&2; exit 1; }

err="$(mktemp)"
trap 'rm -f -- "$err"' EXIT
if ! manifest="$(docker buildx imagetools inspect "$ref" --format '{{ json .Manifest }}' 2> "$err")"; then
  if grep -qiE 'not found|manifest unknown|name unknown' "$err"; then exit 3; fi
  cat -- "$err" >&2
  exit 1
fi
digest="$(jq -r '.digest // empty' <<< "$manifest")"
if ! [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "image-info: no digest for $ref" >&2
  exit 1
fi

# One image: {"config": {...}}; an index of several platforms: {"linux/amd64": {...}, ...}.
image="$(docker buildx imagetools inspect "$name@$digest" --format '{{ json .Image }}')"
value="$(jq -r --arg label "$label" '
  (if has("config") then . else (.["linux/amd64"] // ([to_entries[] | select(.key | startswith("linux/")) | .value] | first) // {}) end)
  | .config.Labels[$label] // empty' <<< "$image")"
printf '%s %s\n' "$digest" "$value"
