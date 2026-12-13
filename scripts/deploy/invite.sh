#!/bin/zsh
# Invite a person on the private host: create their account with no password, or replace the
# code of an account that is not set up yet, and print a one-time setup code to send them.
# Usage: scripts/deploy/invite.sh <login> <display-name> [kg|lb]
#
# Reads DEPLOY_HOST (ssh target) from .deploy.env at the repo root, like deploy-server.sh. On the
# host it runs the running release's server/src/invite.ts (the release in the launchd plist, as
# nightly-backup.sh finds it, so the code matches the database's schema) with the Node the server
# itself runs on (GYM_NEXT_NODE in the plist) and the host database: DATABASE_PATH from the plist
# when the agent sets an absolute one, otherwise data/app.db in the host layout, as
# nightly-backup.sh has it. invite.ts refuses a missing file or another schema, so a wrong path
# fails instead of making a database. Deploy a release that has invite.ts first. Prints one JSON
# line: userId, code, expiresAt. The code is good for 7 days and for one use; the person enters
# it in the app under "I have a setup code".
set -eu

if (( $# < 2 || $# > 3 )) || [[ ${3-kg} != (kg|lb) ]]; then
  print -u2 -r -- "Usage: scripts/deploy/invite.sh <login> <display-name> [kg|lb]"
  exit 1
fi

ROOT=${0:A:h:h:h}
cd "$ROOT"
[[ -f .deploy.env ]] && source ./.deploy.env
: "${DEPLOY_HOST:?set DEPLOY_HOST in .deploy.env}"

# ssh joins its arguments into one line for the host's shell, so each one is single-quoted here:
# a display name with spaces or quotes arrives whole, and nothing in it is run.
ssh "$DEPLOY_HOST" zsh -s -- "${(@qq)@}" <<'REMOTE'
set -eu
setopt pipefail
G="$HOME/Library/Application Support/gym-next"
PLIST="$HOME/Library/LaunchAgents/dev.gym-next.server.plist"
PB=/usr/libexec/PlistBuddy
NODE=$($PB -c 'Print :EnvironmentVariables:GYM_NEXT_NODE' "$PLIST")
RELEASE=$($PB -c 'Print :ProgramArguments:1' "$PLIST" | sed 's#/server/src/main.ts$##')
if [[ ! -f $RELEASE/server/src/invite.ts ]]; then
  print -u2 -r -- "invite: the running release has no invite.ts; deploy the server first"
  exit 1
fi
DB=$($PB -c 'Print :EnvironmentVariables:DATABASE_PATH' "$PLIST" 2>/dev/null) || DB=
[[ $DB == /* ]] || DB="$G/data/app.db"
cd "$RELEASE"
DATABASE_PATH="$DB" "$NODE" server/src/invite.ts "$@"
REMOTE
