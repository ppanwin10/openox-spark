#!/bin/bash
# Decision 0082: This iPhone's core and the web workspace's build, put into the iPhone app when OX_PHONE_HOST is YES (internal builds only).
set -euo pipefail
destination="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/PhoneCore"
rm -rf "$destination"
if [ "${OX_PHONE_HOST:-NO}" != "YES" ]; then exit 0; fi
export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$SRCROOT/../.."
bun apps/linux/phone/build.ts "$destination"
