#!/bin/zsh
# Restore drill: decrypt one encrypted iCloud backup with the age key on the clipboard and check
# it the way a real restore would (scripts/restore-check.ts). Run it on a Mac that syncs the
# iCloud backups folder, monthly and after rotating the backup key.
# Usage: scripts/deploy/restore-drill.sh [gym-next-<ts>.db.age]   (default: the newest one)
#
# Copy the AGE-SECRET-KEY- line from the password manager first, then type (not paste) the
# command, or the paste replaces the key. The key goes from the clipboard to age through a pipe:
# it is never printed, never exported and never written to disk. Only the integrity and
# schemaVersion lines are printed. However the drill ends, the clipboard is cleared and the
# decrypted copy, which holds real data, is deleted.
set -u
umask 077

# PBPASTE, PBCOPY and AGE are only for the test, on machines without the real tools.
PASTE=${PBPASTE:-pbpaste}
COPY=${PBCOPY:-pbcopy}
AGE=${AGE:-age}
CLOUD="$HOME/Library/Mobile Documents/com~apple~CloudDocs/gym-next-backups"

OUT=
# Opening the copy (a WAL database) leaves -wal and -shm files beside it: they go too.
trap '"$COPY" < /dev/null; [[ -n $OUT ]] && rm -f -- "$OUT" "$OUT-wal" "$OUT-shm"' EXIT

fail() {
  print -r -- "restore-drill: $1" >&2
  exit 1
}

(( $# <= 1 )) || fail "usage: restore-drill.sh [file.db.age]"
if (( $# == 1 )); then
  FILE=$1
else
  newest=("$CLOUD"/gym-next-*.db.age(Nom[1]))
  (( ${#newest} == 1 )) || fail "no gym-next-*.db.age in $CLOUD"
  FILE=$newest[1]
fi
[[ -f $FILE ]] || fail "no such file: $FILE"
FILE=${FILE:A}

cd "${0:A:h:h:h}" || fail "repository not found"

k=$("$PASTE")
[[ $k == AGE-SECRET-KEY-* ]] ||
  fail "the clipboard is not an age key: copy the AGE-SECRET-KEY- line and run again"

OUT=$(mktemp "${TMPDIR:-/tmp}/restore-drill.XXXXXX") || fail "cannot create a temporary file"
"$AGE" -d -i <(printf '%s\n' "$k") -o "$OUT" "$FILE" || fail "decrypt failed: wrong key?"
unset k

report=$(node scripts/restore-check.ts "$OUT") || fail "restore check failed"
print -r -- "$report" | grep -E '^  "(integrity|schemaVersion)"'
