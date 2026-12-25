#!/bin/bash
# Optionally refresh the checked-in originals from a Mygorca logo kit.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
resources="$root/resources"
if [ "$#" -gt 0 ]; then
  kit="$1"
  cp "$kit/macos/Mygorca.icns" "$resources/build/icon.icns"
  cp "$kit/macos/Mygorca.iconset/icon_512x512@2x.png" "$resources/icon-dev-mac.png"
  cp "$kit/macos/menubar-template-18.png" "$resources/tray/orca-menu-barTemplate.png"
  cp "$kit/macos/menubar-template-36.png" "$resources/tray/orca-menu-barTemplate@2x.png"
  cp "$kit/png/mygorca-icon-1024-rounded.png" "$resources/build/icon.png"
  cp "$kit/png/mygorca-mark-color-1024.png" "$resources/app-icons/orca-watercolor.png"
  cp "$kit/svg/mygorca-mark-color.svg" "$resources/logo.svg"
  cp "$kit/web/"{favicon.svg,favicon-32x32.png,apple-touch-icon.png} "$root/src/renderer/brand/"
  cp "$kit/web/favicon.ico" "$root/docs/site/public/docs/favicon.ico"
  cp "$kit/png/mygorca-icon-1024-fullbleed.png" "$root/mobile/assets/icon.png"
  cp "$kit/png/mygorca-mark-color-1024.png" "$root/mobile/assets/splash-icon.png"
  cp "$kit/png/mygorca-mono-white-1024.png" "$root/mobile/assets/notification-icon.png"
  cp "$kit/android/adaptive-icon-foreground.png" "$root/mobile/assets/adaptive-icon.png"
  cp "$kit/android/adaptive-icon-background.png" "$root/mobile/assets/adaptive-icon-background.png"
  cp "$kit/web/icon-192.png" "$root/mobile/assets/favicon.png"
fi

cp "$resources/build/icon.png" "$resources/icon.png"
cp "$resources/build/icon.png" "$resources/icon-dev.png"
cp "$resources/icon-dev-mac.png" "$resources/app-icons/orca-blue.png"
cp "$resources/app-icons/orca-watercolor.png" "$resources/app-icons/orca-watercolor-mac.png"
cp "$resources/logo.svg" "$root/docs/site/public/docs/logo.svg"
node "$root/config/scripts/desktop-distribution/windows/trim-windows-icon-source.mjs"
