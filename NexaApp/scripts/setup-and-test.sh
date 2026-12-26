#!/usr/bin/env bash
# Kept for compatibility with the original MVP docs — the maintained script lives at the repo root.
exec bash "$(cd "$(dirname "$0")/../.." && pwd)/scripts/android-sdk.sh" "$@"
