#!/bin/bash
set -eu
cd "$(dirname "$0")"
dest=${1:-Fitbit Air Offline.app}
[[ "$dest" == *.app && ( ! -e "$dest" || -f "$dest/Contents/MacOS/AirOffline" ) ]] || exit 2
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
app="$tmp/Fitbit Air Offline.app"
compile=(swiftc -sdk "$(xcrun --show-sdk-path)" -parse-as-library -target "$(uname -m)-apple-macosx26.0" -module-cache-path "$tmp/cache" Wearable.swift AirOffline.swift)
"${compile[@]}" -D TEST -o "$tmp/Check"
"$tmp/Check"
"${compile[@]}" -o "$tmp/AirOffline"
mkdir -p "$app/Contents/MacOS"
install -m 755 "$tmp/AirOffline" "$app/Contents/MacOS/"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.fitbitair.offline</string>
<key>CFBundleExecutable</key><string>AirOffline</string>
<key>CFBundleName</key><string>Fitbit Air Offline</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSMinimumSystemVersion</key><string>26.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$app"
codesign --verify --strict "$app"
ditto "$app" "$dest"
codesign --verify "$dest"
