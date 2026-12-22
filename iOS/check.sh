#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp metrics.mjs health.mjs iOS/sync.js "$tmp/"
swiftc -target "$(uname -m)-apple-macosx26.0" -sdk "$(xcrun --show-sdk-path)" -module-cache-path "${SWIFT_MODULE_CACHE_PATH:-$tmp/cache}" -parse-as-library Wearable.swift iOS/Download.swift iOS/Google.swift iOS/Library.swift iOS/Tests.swift -o "$tmp/test"
"$tmp/test" "$tmp"
