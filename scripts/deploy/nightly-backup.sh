#!/bin/zsh
# Nightly gym-next backup on the private host: consistent snapshot, integrity + row-count check,
# encrypted iCloud copy. Run by launchd (dev.gym-next.backup, 03:30) and by deploy-server.sh before
# every deploy, which installs this file as bin/nightly-backup.sh. Notifies on failure.
#
# The local snapshot (backups/nightly, 30 kept) stays plaintext for fast restores. iCloud Drive
# gets only gym-next-<ts>.db.age, encrypted with age to the public recipient(s) in
# BACKUP_AGE_RECIPIENTS (default: the host's mini-monitor backup-recipient.txt). The private key
# never lives on the host. Restore: age -d -i key.txt gym-next-<ts>.db.age > app.db
#
# The database backed up is the one the server opens, found as scripts/deploy/invite.sh finds it
# (keep the two in step): the launchd agent's DATABASE_PATH, or the one its run-server.sh ends up
# with after loading secrets.env; ./data/app.db when none is set; a relative path against the
# agent's WorkingDirectory. If that cannot be established the backup fails; it never falls back
# to a fixed file. The first output line names the snapshot and the database it came from.
#
# A deploy also sets INCOMING_WRAPPER to the run-server.sh of the release it is about to start.
# The backup then goes ahead only if that wrapper, started as the deploy will leave the agent,
# opens the same file as the server does now. Otherwise the deploy would back up one database
# and migrate another: the first switch from Node to the wrapper starts loading secrets.env,
# which can name a different one. The nightly run sets nothing and is not affected.
set -u
G="$HOME/Library/Application Support/gym-next"
NODE="$G/node/v24.22.1/bin/node"
PLIST="$HOME/Library/LaunchAgents/dev.gym-next.server.plist"
# PLISTBUDDY and BACKUP_NOTIFY are only for the test, on machines without the real tools.
PB=${PLISTBUDDY:-/usr/libexec/PlistBuddy}
NOTIFY=${BACKUP_NOTIFY:-/usr/bin/osascript}
RELEASE="$($PB -c 'Print :ProgramArguments:1' "$PLIST" | sed 's#/server/src/main.ts$##')"
LOCAL="$G/backups/nightly"
CLOUD="$HOME/Library/Mobile Documents/com~apple~CloudDocs/gym-next-backups"
AGE=${AGE:-/opt/homebrew/bin/age}
RECIPIENTS=${BACKUP_AGE_RECIPIENTS:-"$HOME/Library/Application Support/mini-monitor/backup-recipient.txt"}
KEEP=30

fail() {
  echo "$(date -u +%FT%TZ) FAILED: $1"
  "$NOTIFY" -e "display notification \"$1\" with title \"mvpGym backup failed\"" 2>/dev/null
  exit 1
}

[ -x "$AGE" ] || fail "age not found at $AGE"
[ -s "$RECIPIENTS" ] || fail "age recipients file missing: $RECIPIENTS"
cd "$RELEASE" || fail "release folder missing"

# Which database the server uses. Whatever this job has in DATABASE_PATH is not the server's.
unset DATABASE_PATH
PROGRAM=$($PB -c 'Print :ProgramArguments:0' "$PLIST") || fail "cannot read the server's launchd agent"
WD=$($PB -c 'Print :WorkingDirectory' "$PLIST" 2>/dev/null) || WD=
[[ -z $WD || $WD == /* ]] || fail "the agent's WorkingDirectory ($WD) is not an absolute path"
# main.ts: process.env.DATABASE_PATH ?? './data/app.db'. Set but empty is not unset.
if DB=$($PB -c 'Print :EnvironmentVariables:DATABASE_PATH' "$PLIST" 2>/dev/null); then
  export DATABASE_PATH=$DB
else
  DB=./data/app.db
fi
if [[ $PROGRAM == */scripts/deploy/run-server.sh ]]; then
  # The agent starts the server through its release's wrapper, which loads secrets.env first.
  # Ask that wrapper, with the agent's own Node and directory, what the server ends up with.
  GYM_NEXT_NODE=$($PB -c 'Print :EnvironmentVariables:GYM_NEXT_NODE' "$PLIST" 2>/dev/null) ||
    fail "the launchd agent has no GYM_NEXT_NODE"
  export GYM_NEXT_NODE
  DB=$(cd "${WD:-/}" && "$PROGRAM" -p 'process.env.DATABASE_PATH ?? "./data/app.db"') ||
    fail "cannot tell which database the server uses: its run-server.sh did not start (secrets.env?)"
fi
[[ -n $DB ]] || fail "the server's DATABASE_PATH is set but empty, so it is not using a database file"
if [[ $DB != /* ]]; then
  [[ -n $WD ]] ||
    fail "the server's database path ($DB) is relative and the agent has no WorkingDirectory"
  DB="$WD/${DB#./}"
fi

if [[ -n ${INCOMING_WRAPPER-} ]]; then
  # What the deploy is about to do to the agent: the same DATABASE_PATH and WorkingDirectory,
  # the incoming wrapper in the program slot, and (the first time) today's program as its Node.
  [[ $PROGRAM == */scripts/deploy/run-server.sh ]] || export GYM_NEXT_NODE=$PROGRAM
  NEXT=$(cd "${WD:-/}" && "$INCOMING_WRAPPER" -p 'process.env.DATABASE_PATH ?? "./data/app.db"') ||
    fail "cannot tell which database the incoming release would use: its run-server.sh did not start (secrets.env?)"
  [[ -n $NEXT ]] || fail "the incoming release would start with an empty DATABASE_PATH"
  if [[ $NEXT != /* ]]; then
    [[ -n $WD ]] ||
      fail "the incoming release's database path ($NEXT) is relative and the agent has no WorkingDirectory"
    NEXT="$WD/${NEXT#./}"
  fi
  # -ef: the same file on disk, whatever the two paths look like.
  [[ -f $NEXT && $NEXT -ef $DB ]] ||
    fail "the incoming release would open $NEXT, but the server is using $DB (secrets.env?). Not backing up one database for a deploy that would migrate another"
fi

out=$(DATABASE_PATH="$DB" BACKUP_DIR="$LOCAL" BACKUP_KEEP=$KEEP "$NODE" scripts/backup.ts 2>&1) || fail "snapshot: $out"
snap="${${out#backup ok: }%%$'\n'*}"
echo "$(date -u +%FT%TZ) backup ok: $snap (database $DB)"
[[ $out != *$'\n'* ]] || print -r -- "${out#*$'\n'}"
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
[ -s "$CLOUD/$name" ] || fail "iCloud copy not found"

# Prune iCloud to KEEP copies without listing it: macOS lets launchd jobs read and write iCloud
# Drive paths they already know but not list folders, so a glob there finds nothing. Instead keep
# our own list of copied names (oldest first) and delete by full path. Seed a missing list from an
# interactive shell: (cd "$CLOUD" && ls gym-next-*.db.age) > "$LIST"
LIST="$G/backups/icloud-copies.txt"
copies=()
[ -f "$LIST" ] && copies=(${(f)"$(<"$LIST")"})
copies=(${(M)copies:#gym-next-*.db.age}) # only names this script writes: never a path
copies=(${copies:#${(b)name}} $name)
pruned=0 stuck=''
while (( ${#copies} > KEEP )); do
  /bin/rm -f -- "$CLOUD/${copies[1]}" || { stuck=${copies[1]}; break }
  shift copies
  (( pruned++ ))
done
print -rl -- $copies >"$LIST.tmp" && mv -f -- "$LIST.tmp" "$LIST" || fail "write $LIST"
[ -z "$stuck" ] || fail "iCloud prune: could not delete $stuck"
# The host monitor alerts when this goes stale: the local snapshot alone can be fresh while the
# off-site copy fails, and the monitor (a launchd job) cannot list iCloud to see for itself.
date +%s >"$G/backups/icloud-last-ok"
echo "$(date -u +%FT%TZ) encrypted copy to iCloud: $name (${#copies} kept, $pruned pruned)"
