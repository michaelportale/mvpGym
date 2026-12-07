#!/bin/zsh
# Build the iPhone app at the current commit and upload it to TestFlight.
# Usage: scripts/deploy/build-testflight.sh [--no-upload]
#
# Reads from .deploy.env at the repo root (git-ignored), else from the environment:
#   SERVER_URL   the server address built into the app (expo.extra.serverUrl)
#   APPLE_TEAM   the Apple developer team ID used for signing
# The upload uses the Apple account signed in to Xcode, unless ASC_KEY_PATH, ASC_KEY_ID and
# ASC_ISSUER_ID name an App Store Connect API key (CI: .github/workflows/release.yml); then
# both xcodebuild calls authenticate with that key. SKIP_NPM_CI=1 skips `npm ci` in app/ (CI
# installs it earlier, before the key exists, so install scripts never run beside it).
# app/app.json is changed only for the build and always restored, so the server address never reaches git. The build number is the
# UTC time (YYYYMMDDHHMM), so each upload is higher than the last. APP_VARIANT=production makes
# app/app.config.ts keep the store bundle ID and name; any other build gets the `.dev` variant.
set -eu
setopt pipefail

ROOT=${0:A:h:h:h}
BUNDLE_ID=io.github.michaelportale.opengym
cd "$ROOT"
[[ -f .deploy.env ]] && source ./.deploy.env
: "${SERVER_URL:?set SERVER_URL in .deploy.env or the environment}"
: "${APPLE_TEAM:?set APPLE_TEAM in .deploy.env or the environment}"
AUTH=()
if [[ -n ${ASC_KEY_PATH:-}${ASC_KEY_ID:-}${ASC_ISSUER_ID:-} ]]; then
  : "${ASC_KEY_PATH:?set ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID together}"
  : "${ASC_KEY_ID:?set ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID together}"
  : "${ASC_ISSUER_ID:?set ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID together}"
  [[ -r $ASC_KEY_PATH ]] ||
    { print -r -- "testflight: ASC_KEY_PATH is not a readable file"; exit 1; }
  AUTH=(-authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID")
fi
UPLOAD=1
[[ ${1:-} == --no-upload ]] && UPLOAD=0

say() { print -r -- "testflight: $*" }

[[ -z $(git status --porcelain) ]] || { say "commit or stash your changes first"; exit 1; }
BUILD=$(date -u +%Y%m%d%H%M)
OUT=$(mktemp -d)
cp app/app.json "$OUT/app.json"
trap 'cp "$OUT/app.json" "$ROOT/app/app.json"' EXIT
say "build $BUILD of $(git log -1 --format='%h %s')"

node -e '
  const fs = require("node:fs")
  const [file, url, build] = process.argv.slice(1)
  const config = JSON.parse(fs.readFileSync(file, "utf8"))
  config.expo.extra = { ...config.expo.extra, serverUrl: url }
  config.expo.ios.buildNumber = build
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n")
' app/app.json "$SERVER_URL" "$BUILD"

export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 # CocoaPods fails without a UTF-8 locale
export APP_VARIANT=production # the store bundle ID, not the .dev one (app/app.config.ts)
[[ ${SKIP_NPM_CI:-} == 1 ]] || (cd app && npm ci --silent --no-audit --no-fund)
(cd app && npx expo prebuild --platform ios --clean)

ARCHIVE="$OUT/mvpGym-$BUILD.xcarchive"
say "archiving (several minutes; log: $OUT/archive.log)"
xcodebuild -workspace app/ios/mvpGym.xcworkspace -scheme mvpGym -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$ARCHIVE" \
  DEVELOPMENT_TEAM="$APPLE_TEAM" CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates "${AUTH[@]}" \
  archive >"$OUT/archive.log" 2>&1 || { tail -20 "$OUT/archive.log"; say "archive failed"; exit 1; }

built=$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleVersion' "$ARCHIVE/Info.plist")
[[ $built == "$BUILD" ]] || { say "archive has build $built, expected $BUILD"; exit 1; }
bundle=$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleIdentifier' "$ARCHIVE/Info.plist")
[[ $bundle == "$BUNDLE_ID" ]] || { say "archive has bundle ID $bundle, expected $BUNDLE_ID"; exit 1; }
config=$(find "$ARCHIVE/Products/Applications" -name app.config | head -1)
grep -qF "\"serverUrl\":\"$SERVER_URL\"" "$config" || { say "server address missing from build"; exit 1; }
say "archived: $ARCHIVE"

if (( ! UPLOAD )); then
  say "--no-upload: stopping before the upload"
  exit 0
fi

cat >"$OUT/ExportOptions.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>upload</string>
<key>teamID</key><string>$APPLE_TEAM</string>
<key>signingStyle</key><string>automatic</string>
<key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
EOF
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$OUT/ExportOptions.plist" \
  -exportPath "$OUT/export" -allowProvisioningUpdates "${AUTH[@]}" >"$OUT/upload.log" 2>&1 ||
  { tail -20 "$OUT/upload.log"; say "upload failed"; exit 1; }
grep -q 'Upload succeeded' "$OUT/upload.log" || { tail -20 "$OUT/upload.log"; say "upload not confirmed"; exit 1; }
say "uploaded build $BUILD; TestFlight emails you when it has processed"
