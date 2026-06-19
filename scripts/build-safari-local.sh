#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_PATH="$ROOT_DIR/safari/Velos/Velos/Velos.xcodeproj"
SCHEME="Velos (macOS)"
XCODE_HOME="$ROOT_DIR/.xcode-home"
DERIVED_DATA_PATH="$ROOT_DIR/.velos-local"
DIST_DIR="$ROOT_DIR/dist"
OUTPUT_APP="$DIST_DIR/Velos.app"
OUTPUT_ZIP="$DIST_DIR/Velos-macOS-local.zip"
BUILT_APP="$DERIVED_DATA_PATH/Build/Products/Debug/Velos.app"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Versions/Current/Frameworks/LaunchServices.framework/Versions/Current/Support/lsregister"
PLUGIN_PATH_SUFFIX="Contents/PlugIns/Velos Extension.appex"

mkdir -p \
  "$XCODE_HOME/Library/Logs" \
  "$XCODE_HOME/Library/Developer" \
  "$XCODE_HOME/Library/Caches" \
  "$DIST_DIR"

rm -rf "$DERIVED_DATA_PATH" "$OUTPUT_APP" "$OUTPUT_ZIP"

env \
  HOME="$XCODE_HOME" \
  CFFIXED_USER_HOME="$XCODE_HOME" \
  xcodebuild \
    -jobs 1 \
    -project "$PROJECT_PATH" \
    -scheme "$SCHEME" \
    -configuration Debug \
    -destination "platform=macOS" \
    -derivedDataPath "$DERIVED_DATA_PATH" \
    CODE_SIGN_STYLE=Manual \
    CODE_SIGN_IDENTITY=- \
    DEVELOPMENT_TEAM= \
    SWIFT_ENABLE_EXPLICIT_MODULES=NO \
    build

ditto "$BUILT_APP" "$OUTPUT_APP"
codesign --verify --deep --strict --verbose=2 "$BUILT_APP"
codesign --verify --deep --strict --verbose=2 "$OUTPUT_APP"

# Keep the build output from becoming a second LaunchServices/PlugInKit source.
pluginkit -r "$BUILT_APP/$PLUGIN_PATH_SUFFIX" >/dev/null 2>&1 || true
"$LSREGISTER" -u "$BUILT_APP" >/dev/null 2>&1 || true

ditto -c -k --sequesterRsrc --keepParent "$OUTPUT_APP" "$OUTPUT_ZIP"

printf 'Built app: %s\n' "$OUTPUT_APP"
printf 'Zipped app: %s\n' "$OUTPUT_ZIP"
