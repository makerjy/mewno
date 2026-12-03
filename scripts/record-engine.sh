#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p src-tauri/binaries .build/swift-cache
swiftflags=()
for flag in ${CFLAGS:-}; do swiftflags+=(-Xcc "$flag"); done
xcrun swiftc "${swiftflags[@]+"${swiftflags[@]}"}" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker src-tauri/Info.plist -swift-version 5 -O -target arm64-apple-macos14.0 -module-cache-path .build/swift-cache native/SystemAudioTap.swift native/RecordingTracks.swift native/ChromeTab.swift native/Lecture.swift native/record.swift -o src-tauri/binaries/mewno-record-aarch64-apple-darwin
