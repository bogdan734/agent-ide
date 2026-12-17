#!/bin/sh
# Makes agent-ide.app, a launcher of this checkout with the project's icon, to double-click (macOS).
# usage: scripts/make-app.sh <folder>    for example: scripts/make-app.sh ~/Desktop
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
app="$1/agent-ide.app"
id=dev.agent-ide.launcher

if [ -e "$app" ] && ! grep -qs "$id" "$app/Contents/Info.plist"; then
  echo "$app was not made by this script: move it away first" >&2
  exit 1
fi
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/AppIcon.iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" "$root/assets/icon.png" --out "$work/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) "$root/assets/icon.png" --out "$work/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$work/AppIcon.iconset" -o "$app/Contents/Resources/AppIcon.icns"

cat >"$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>agent-ide</string>
  <key>CFBundleIdentifier</key><string>$id</string>
  <key>CFBundleExecutable</key><string>launch</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
</dict>
</plist>
PLIST

quoted=$(printf %s "$root" | sed "s/'/'\\\\''/g")
{
  printf '#!/bin/sh\n'
  printf "cd '%s' || { /usr/bin/osascript -e 'display alert \"agent-ide\" message \"Its project folder is gone.\"'; exit 1; }\n" "$quoted"
  cat <<'LAUNCH'
log="$HOME/Library/Logs/agent-ide.log"
# node, the agents and their CLIs are on your shell's PATH, which apps started from Finder do not get
found=$("${SHELL:-/bin/zsh}" -ilc 'echo "::$PATH"' 2>/dev/null | sed -n 's/^:://p' | tail -1)
export PATH="${found:-$PATH}"
unset ELECTRON_RUN_AS_NODE
# while the app runs, a second start only brings its window forward
if ! pgrep -qf "$PWD/node_modules/electron/dist"; then
  /usr/bin/osascript -e 'display notification "Building, a few seconds" with title "agent-ide"'
  if ! npm run build >"$log" 2>&1; then
    /usr/bin/osascript -e "display alert \"agent-ide did not build\" message \"See $log\""
    exit 1
  fi
fi
exec "$(node -p 'require("electron")')" . >>"$log" 2>&1
LAUNCH
} >"$app/Contents/MacOS/launch"
chmod +x "$app/Contents/MacOS/launch"
echo "$app"
