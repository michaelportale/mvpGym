#!/bin/zsh
# Nightly gym-next backup on the private host: consistent snapshot, integrity + row-count check,
# encrypted iCloud copy. Run by launchd (dev.gym-next.backup, 03:30) and by deploy-server.sh before
# every deploy, which installs this file as bin/nightly-backup.sh. Notifies on failure.
#
# The local snapshot (backups/nightly, 30 kept) stays plaintext for fast restores. iCloud Drive
# gets only gym-next-<ts>.db.age, encrypted with age to the public recipient(s) in
# BACKUP_AGE_RECIPIENTS (default: the host's mini-monitor backup-recipient.txt). The private key
# never lives on the host. Restore: age -d -i key.txt gym-next-<ts>.db.age > app.db
set -u
G="$HOME/Library/Application Support/gym-next"
NODE="$G/node/v24.22.1/bin/node"
DB="$G/data/app.db"
RELEASE="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:1' "$HOME/Library/LaunchAgents/dev.gym-next.server.plist" | sed 's#/server/src/main.ts$##')"
LOCAL="$G/backups/nightly"
CLOUD="$HOME/Library/Mobile Documents/com~apple~CloudDocs/gym-next-backups"
AGE=${AGE:-/opt/homebrew/bin/age}
RECIPIENTS=${BACKUP_AGE_RECIPIENTS:-"$HOME/Library/Application Support/mini-monitor/backup-recipient.txt"}
KEEP=30

fail() {
  echo "$(date -u +%FT%TZ) FAILED: $1"
  /usr/bin/osascript -e "display notification \"$1\" with title \"gym-next backup failed\"" 2>/dev/null
  exit 1
}

[ -x "$AGE" ] || fail "age not found at $AGE"
[ -s "$RECIPIENTS" ] || fail "age recipients file missing: $RECIPIENTS"
cd "$RELEASE" || fail "release folder missing"
out=$(DATABASE_PATH="$DB" BACKUP_DIR="$LOCAL" BACKUP_KEEP=$KEEP "$NODE" scripts/backup.ts 2>&1) || fail "snapshot: $out"
echo "$(date -u +%FT%TZ) $out"
snap="${${out#backup ok: }%%$'\n'*}"
"$NODE" scripts/restore-check.ts "$snap" >/dev/null 2>&1 || fail "integrity check on $snap"
chmod 600 "$snap"
[ -d "$CLOUD" ] || fail "iCloud Drive folder missing"

# Encrypt next to the local snapshot, check it is an age file, then copy. iCloud never sees a
# partial or plaintext file.
name="${snap:t}.age"
enc="$LOCAL/.tmp-$name"
trap '/bin/rm -f -- "$enc"' EXIT
"$AGE" -R "$RECIPIENTS" -o "$enc" "$snap" || fail "encrypt $snap"
[ -s "$enc" ] && [[ $(head -c 21 "$enc") == age-encryption.org/v1 ]] || fail "encrypted file is not an age file"
chmod 600 "$enc"
cp "$enc" "$CLOUD/$name" || fail "iCloud copy"
old=("$CLOUD"/gym-next-*.db.age(N)) # zsh sorts by name: timestamps, oldest first
(( ${#old} > KEEP )) && rm -f -- "${(@)old[1,$(( ${#old} - KEEP ))]}"
echo "$(date -u +%FT%TZ) encrypted copy to iCloud: $name"
