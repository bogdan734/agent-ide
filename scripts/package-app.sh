#!/bin/sh
# Makes release/agent-ide.app and release/agent-ide.dmg from the installed Electron (macOS). The app is signed ad hoc:
# it runs on this Mac; on another one macOS asks the person to allow it first.
# usage: scripts/package-app.sh
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
npm run build

release="$root/release"
app="$release/agent-ide.app"
contents="$app/Contents"
rm -rf "$release"
mkdir -p "$release"
cp -R node_modules/electron/dist/Electron.app "$app"

set_key() { # plist key value
  /usr/libexec/PlistBuddy -c "Set :$2 $3" "$1" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :$2 string $3" "$1"
}
mv "$contents/MacOS/Electron" "$contents/MacOS/agent-ide"
for key in CFBundleExecutable CFBundleName CFBundleDisplayName; do set_key "$contents/Info.plist" "$key" agent-ide; done
set_key "$contents/Info.plist" CFBundleIdentifier dev.agent-ide.app
set_key "$contents/Info.plist" CFBundleIconFile AppIcon.icns
set_key "$contents/Info.plist" CFBundleShortVersionString "$(node -p 'require("./package.json").version')"
/usr/libexec/PlistBuddy -c 'Delete :ElectronAsarIntegrity' "$contents/Info.plist"

# Electron looks for its helpers under the app's own name
for kind in '' ' (GPU)' ' (Plugin)' ' (Renderer)'; do
  helper="$contents/Frameworks/agent-ide Helper$kind.app"
  mv "$contents/Frameworks/Electron Helper$kind.app" "$helper"
  mv "$helper/Contents/MacOS/Electron Helper$kind" "$helper/Contents/MacOS/agent-ide Helper$kind"
  set_key "$helper/Contents/Info.plist" CFBundleExecutable "agent-ide Helper$kind"
  set_key "$helper/Contents/Info.plist" CFBundleName "agent-ide Helper$kind"
  set_key "$helper/Contents/Info.plist" CFBundleIdentifier "dev.agent-ide.app.helper$(printf %s "$kind" | tr -cd 'A-Za-z')"
done

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/AppIcon.iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" assets/icon.png --out "$work/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) assets/icon.png --out "$work/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$work/AppIcon.iconset" -o "$contents/Resources/AppIcon.icns"
rm "$contents/Resources/electron.icns" "$contents/Resources/default_app.asar"

# the app itself: the build, and the packages it needs at run time (never the development ones)
mkdir -p "$contents/Resources/app"
cp package.json "$contents/Resources/app/"
cp -R out "$contents/Resources/app/"
npm ls --omit=dev --all --parseable | tail -n +2 | while IFS= read -r package; do
  inside=${package#"$root"/}
  mkdir -p "$contents/Resources/app/$(dirname "$inside")"
  cp -R "$package" "$contents/Resources/app/$inside"
done

# the app's own binary never serves as a plain node, nor takes a debugger or NODE_OPTIONS from whoever starts it:
# otherwise any process could run code with the app's access to the person's folders
node --input-type=module -e '
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
await flipFuses(process.argv[1], {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
});' "$app"
codesign --force --deep --sign - "$app" 2>/dev/null
codesign --verify --deep "$app"

mkdir "$work/disk"
cp -R "$app" "$work/disk/"
ln -s /Applications "$work/disk/Applications"
hdiutil create -quiet -volname agent-ide -srcfolder "$work/disk" -ov -format UDZO "$release/agent-ide.dmg"
echo "$app"
echo "$release/agent-ide.dmg"
