#!/bin/zsh
# The launchd program for the gym-next server: load the host's secrets.env when present, then
# exec Node. Each release carries its own copy; the plist runs
#   <release>/scripts/deploy/run-server.sh <release>/server/src/main.ts
# with the Node binary in GYM_NEXT_NODE. Prints no secret values.
set -eu

G="$HOME/Library/Application Support/gym-next"
SECRETS="$G/secrets.env"

if [[ -e $SECRETS ]]; then
  # Only a file of this user's, readable by nobody else, is trusted.
  if [[ ! -f $SECRETS || ! -O $SECRETS || $(stat -f '%Lp' "$SECRETS") != 600 ]]; then
    print -u2 -r -- "run-server: refusing $SECRETS: it must be a file you own with mode 600"
    exit 78
  fi
  set -a
  source "$SECRETS"
  set +a
fi

exec "${GYM_NEXT_NODE:?run-server: set GYM_NEXT_NODE in the launchd plist}" "$@"
