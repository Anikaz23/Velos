#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_APP="${SOURCE_APP:-$ROOT_DIR/dist/Velos.app}"
TARGET_APP="${1:-/Applications/Velos.app}"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Versions/Current/Frameworks/LaunchServices.framework/Versions/Current/Support/lsregister"
PLUGIN_PATH_SUFFIX="Contents/PlugIns/Velos Extension.appex"
APP_BUNDLE_ID="com.anikaitkadamb.velos"
EXTENSION_BUNDLE_ID="${APP_BUNDLE_ID}.Extension"
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/.velos-backups}"

find_registered_paths() {
  local bundle_id="$1"

  "$LSREGISTER" -dump | awk -v bundle_id="$bundle_id" '
    $1 == "path:" {
      path = $0
      sub(/^path:[[:space:]]+/, "", path)
      sub(/[[:space:]]+\(0x[0-9a-f]+\)$/, "", path)
    }
    $1 == "identifier:" && $2 == bundle_id && path != "" {
      print path
    }
  ' | awk '!seen[$0]++'
}

if [[ ! -d "$SOURCE_APP" ]]; then
  printf 'Missing built app: %s\n' "$SOURCE_APP" >&2
  printf 'Run bash scripts/build-safari-local.sh first.\n' >&2
  exit 1
fi

mkdir -p "$(dirname "$TARGET_APP")"
mkdir -p "$BACKUP_DIR"

if [[ -d "$TARGET_APP" ]]; then
  BACKUP_APP="$BACKUP_DIR/Velos-$(date +%Y%m%d-%H%M%S).app"
  mv "$TARGET_APP" "$BACKUP_APP"
  printf 'Backed up previous app to: %s\n' "$BACKUP_APP"
fi

ditto "$SOURCE_APP" "$TARGET_APP"

while IFS= read -r registered_app; do
  [[ -n "$registered_app" ]] || continue
  [[ "$registered_app" == "$TARGET_APP" ]] && continue

  "$LSREGISTER" -u "$registered_app" >/dev/null 2>&1 || true
done < <(find_registered_paths "$APP_BUNDLE_ID")

while IFS= read -r registered_extension; do
  [[ -n "$registered_extension" ]] || continue
  [[ "$registered_extension" == "$TARGET_APP/$PLUGIN_PATH_SUFFIX" ]] && continue

  pluginkit -r "$registered_extension" >/dev/null 2>&1 || true
  "$LSREGISTER" -u "$registered_extension" >/dev/null 2>&1 || true
done < <(find_registered_paths "$EXTENSION_BUNDLE_ID")

if [[ "$TARGET_APP" != "$SOURCE_APP" ]]; then
  pluginkit -r "$SOURCE_APP/$PLUGIN_PATH_SUFFIX" >/dev/null 2>&1 || true
  "$LSREGISTER" -u "$SOURCE_APP" >/dev/null 2>&1 || true
fi

"$LSREGISTER" -gc >/dev/null 2>&1 || true
"$LSREGISTER" -f -R -trusted "$TARGET_APP"
pluginkit -a "$TARGET_APP/$PLUGIN_PATH_SUFFIX"

printf 'Installed app: %s\n' "$TARGET_APP"
printf 'Registered plugin: %s\n' "$TARGET_APP/$PLUGIN_PATH_SUFFIX"
