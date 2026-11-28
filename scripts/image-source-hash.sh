#!/usr/bin/env bash
# Prints one SHA-256 over everything the Docker image is built from: the Dockerfile,
# .dockerignore and every file its COPY lines bring in (package.json, package-lock.json,
# visual.config.json, src/). The release workflow stores it in the published image as
# the label io.github.abhishek-k-33.visual-ci.source-sha256; the GitHub Action computes
# it again from its own folder and only uses a published image whose label matches, so
# `uses: ...@main` (or any commit after a release) never runs older code than its own.
#
#   bash scripts/image-source-hash.sh <folder>   (the repository or the action folder)
#
# Fails (non-zero, nothing on stdout) when a file is missing. tests/release.test.js
# checks that the list covers every COPY source in the Dockerfile.
set -euo pipefail
cd -- "${1:?usage: image-source-hash.sh <folder>}"
# One "<sha256>  <path>" line per file, in a fixed order; a missing file fails here (set -e).
sums="$(
  {
    printf '%s\0' Dockerfile .dockerignore package.json package-lock.json visual.config.json
    find src -type f -print0 | LC_ALL=C sort -z
  } | LC_ALL=C xargs -0 sha256sum --
)"
printf '%s\n' "$sums" | sha256sum | cut -d ' ' -f 1
