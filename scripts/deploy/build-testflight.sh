#!/bin/zsh
# Build the iPhone app at the current commit and upload it to TestFlight.
# Usage: scripts/deploy/build-testflight.sh [--no-upload | --check]
# --check runs the checks an upload starts with (settings, clean tree, Xcode sign-in) and stops
# before building anything; ship.sh uses it before it deploys the server.
#
# Reads from .deploy.env at the repo root (git-ignored), else from the environment:
#   SERVER_URL   the server address built into the app (expo.extra.serverUrl)
#   APPLE_TEAM   the Apple developer team ID used for signing
# The upload uses the Apple account signed in to Xcode, unless ASC_KEY_PATH, ASC_KEY_ID and
# ASC_ISSUER_ID name an App Store Connect API key (CI: .github/workflows/release.yml); then
# both xcodebuild calls authenticate with that key. SKIP_NPM_CI=1 skips `npm ci` in app/ (CI
# installs it earlier, before the key exists, so install scripts never run beside it).
# An upload with the Xcode account checks that sign-in first, so an expired one fails in seconds
# and not after the archive.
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
check=
clean_up() {
  [[ -z $check ]] || kill -9 $check 2>/dev/null || true
  cp "$OUT/app.json" "$ROOT/app/app.json"
}
trap clean_up EXIT
# Ctrl-C alone ends zsh without the EXIT trap, which left the server address in app.json. `exit` in
# these traps skips it too while a function runs, so they clean up themselves.
trap 'clean_up; exit 130' INT
trap 'clean_up; exit 143' TERM HUP
say "build $BUILD of $(git log -1 --format='%h %s')"

# Export options for an App Store upload; $1 is the signing part.
upload_options() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>upload</string>
<key>teamID</key><string>$APPLE_TEAM</string>
$1
<key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
EOF
}

# Xcode has no command that checks its App Store Connect sign-in. An upload does it early, so start
# one with an empty stand-in archive and stop it at the first successful answer from App Store
# Connect: soon after, Xcode creates an empty upload record there. The destination must be
# "upload", because "export" goes on without an account. The stand-in can never be uploaded: it is
# to be signed with a profile that does not exist. Only a refused sign-in stops the build. The log
# line is Xcode's own and may change, so any other outcome is a warning.
check_sign_in() {
  local stub="$OUT/sign-in.xcarchive" log="$OUT/sign-in.log" logs= accepted= info
  local app="$stub/Products/Applications/Check.app"
  local head='<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>'
  info="<key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
<key>CFBundleShortVersionString</key><string>0.0.1</string><key>CFBundleVersion</key><string>1</string>"
  mkdir -p "$app"
  print -r -- "$head$info<key>CFBundleExecutable</key><string>Check</string>
<key>CFBundlePackageType</key><string>APPL</string><key>MinimumOSVersion</key><string>17.0</string>
<key>CFBundleSupportedPlatforms</key><array><string>iPhoneOS</string></array>
<key>DTPlatformName</key><string>iphoneos</string></dict></plist>" >"$app/Info.plist"
  print -r -- "$head<key>ArchiveVersion</key><integer>2</integer>
<key>CreationDate</key><date>2026-01-01T00:00:00Z</date>
<key>Name</key><string>Check</string><key>SchemeName</key><string>Check</string>
<key>ApplicationProperties</key><dict>$info
<key>ApplicationPath</key><string>Applications/Check.app</string>
<key>Architectures</key><array><string>arm64</string></array>
<key>SigningIdentity</key><string></string><key>Team</key><string>$APPLE_TEAM</string>
</dict></dict></plist>" >"$stub/Info.plist"
  # Xcode refuses an archive with nothing to sign before it looks at the sign-in.
  print 'int main(void) { return 0; }' >"$OUT/check.c"
  xcrun --sdk iphoneos clang -arch arm64 -miphoneos-version-min=17.0 "$OUT/check.c" \
    -o "$app/Check" >"$OUT/check.log" 2>&1 || true
  upload_options "<key>signingStyle</key><string>manual</string>
<key>signingCertificate</key><string>none</string><key>provisioningProfiles</key><dict>
<key>$BUNDLE_ID</key><string>sign-in check, never signs</string></dict>" >"$OUT/sign-in.plist"

  xcodebuild -exportArchive -archivePath "$stub" -exportOptionsPlist "$OUT/sign-in.plist" \
    -exportPath "$OUT/sign-in" >"$log" 2>&1 &
  check=$!
  for _ in {1..300}; do
    kill -0 $check 2>/dev/null || break
    logs=$(sed -n 's/.*Created bundle at path "\(.*\)"\.$/\1/p' "$log")
    if [[ -n $logs ]] && grep -q \
      'status code 200 to a GET request to URL: https://appstoreconnect\.apple\.com/' \
      "$logs/IDEDistributionAppStoreConnect.log" 2>/dev/null; then
      accepted=1
      break
    fi
    sleep 0.1
  done
  kill -9 $check 2>/dev/null || true
  wait $check 2>/dev/null || true
  check=

  if [[ -n $accepted ]]; then
    say "App Store Connect sign-in works"
  elif grep -qE 'Failed to Use Accounts|App Store Connect access for .* is required' "$log"; then
    grep -oE 'Your session has expired|App Store Connect access for .* is required' "$log" | sort -u || true
    say "Xcode is not signed in to App Store Connect, so the upload would fail. Nothing was built."
    say "1. Xcode > Settings > Accounts (Apple Accounts): sign in again, with the two-factor code"
    say "2. check that team $APPLE_TEAM is listed under that account"
    say "3. if it still fails, look for an agreement to accept at https://appstoreconnect.apple.com"
    say "4. run this script again"
    exit 1
  else
    tail -5 "$log"
    say "could not check the App Store Connect sign-in; building anyway"
  fi
}
(( ! UPLOAD || ${#AUTH} )) || check_sign_in
[[ ${1:-} != --check ]] || { say "--check: ready to build"; exit 0; }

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

upload_options "<key>signingStyle</key><string>automatic</string>" >"$OUT/ExportOptions.plist"
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$OUT/ExportOptions.plist" \
  -exportPath "$OUT/export" -allowProvisioningUpdates "${AUTH[@]}" >"$OUT/upload.log" 2>&1 ||
  { tail -20 "$OUT/upload.log"; say "upload failed"; exit 1; }
grep -q 'Upload succeeded' "$OUT/upload.log" || { tail -20 "$OUT/upload.log"; say "upload not confirmed"; exit 1; }
say "uploaded build $BUILD; TestFlight emails you when it has processed"
