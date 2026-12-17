#!/bin/sh
# Builds the fixture app for the iOS simulator with swiftc, so no Xcode project is needed. Prints the .app path.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out="${1:-$here/build}"
app="$out/Fixture.app"
rm -rf "$app"
mkdir -p "$app"
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
swiftc -parse-as-library -sdk "$sdk" -target "$(uname -m)-apple-ios17.0-simulator" -o "$app/Fixture" "$here/App.swift"
cp "$here/Info.plist" "$app/Info.plist"
echo "$app"
