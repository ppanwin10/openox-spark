#!/bin/bash
set -euo pipefail

ROOT="$(cd "$SRCROOT/../.." && /bin/pwd -P)"
DEST="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/HostRuntime"
BUN="${OX_NATIVE_BUN:-}"
if [ -z "$BUN" ]; then
  for candidate in "$HOME/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do
    if [ -x "$candidate" ]; then BUN="$candidate"; break; fi
  done
fi
if [ ! -x "$BUN" ]; then
  echo "error: Bun is needed to bundle the Host; install it or set OX_NATIVE_BUN" >&2
  exit 1
fi

SOURCES=(apps/linux/src apps/linux/web apps/cli/src packages/agent packages/protocol packages/services apps/shared
  apps/ios/Resources/Pele.bundle package.json bun.lock LICENSE apps/linux/package.json apps/cli/package.json apps/cli/LICENSE
  apps/linux/scripts/mac-host-console.ts)
mkdir -p "$DEST/bin" "$DEST/runtime"
cd "$ROOT"
for path in "${SOURCES[@]}"; do rm -rf "$DEST/runtime/$path"; done
git ls-files -z -- "${SOURCES[@]}" | while IFS= read -r -d '' path; do
  if [ -e "$path" ]; then printf '%s\0' "$path"; fi
done | /usr/bin/tar --null -T - -cf - | /usr/bin/tar -xpf - -C "$DEST/runtime"
for workspace in . apps/linux apps/cli packages/agent packages/protocol packages/services; do
  if [ -d "$ROOT/$workspace/node_modules" ]; then
    mkdir -p "$DEST/runtime/$workspace/node_modules"
    /usr/bin/rsync -a --delete "$ROOT/$workspace/node_modules/" "$DEST/runtime/$workspace/node_modules/"
  fi
done
/bin/cp -c -f "$BUN" "$DEST/bin/bun" 2>/dev/null || /bin/cp -f "$BUN" "$DEST/bin/bun"
BUN_VERSION="$("$BUN" --version)"
printf 'Bun %s (https://bun.sh) is MIT-licensed and includes third-party components under their own licenses.\nLicense and notices for this version: https://github.com/oven-sh/bun/blob/bun-v%s/LICENSE.md\n' \
  "$BUN_VERSION" "$BUN_VERSION" > "$DEST/BUN-LICENSE.txt"

cat > "$DEST/bin/open-in-app" <<'HELPER'
#!/bin/sh
APP="$(cd "$(dirname "$0")/../../../.." && /bin/pwd -P)"
exec /usr/bin/open -a "$APP" "openox-agent://open/$1"
HELPER
chmod 755 "$DEST/bin/open-in-app"

DIRTY=false
if [ -n "$(git status --porcelain -- apps/linux packages apps/cli apps/shared)" ]; then DIRTY=true; fi
printf '{"source":"%s","uncommittedChanges":%s,"bun":"%s"}\n' "$(git rev-parse HEAD)" "$DIRTY" "$("$BUN" --version)" > "$DEST/BUILD.json"
xattr -cr "$DEST" 2>/dev/null || true
