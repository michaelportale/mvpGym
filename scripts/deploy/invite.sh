#!/bin/zsh
# Invite a person on the private host: create their account with no password, or replace the
# code of an account that is not set up yet, and print a one-time setup code to send them.
# Usage: scripts/deploy/invite.sh <login> <display-name> [kg|lb]
#
# Reads DEPLOY_HOST (ssh target) from .deploy.env at the repo root, like deploy-server.sh. On the
# host it runs the running release's server/src/invite.ts (the release in the launchd plist, so
# the code matches the database's schema) on the database the server itself opens. To find that
# file it asks the release's run-server.sh, started as launchd starts it (the agent's
# GYM_NEXT_NODE and DATABASE_PATH, from its WorkingDirectory), what path the server ends up
# with: the wrapper loads secrets.env (with its ownership and mode checks) exactly as it does
# for the server, so a path set or derived there is followed. The path is then resolved as
# main.ts resolves it: DATABASE_PATH, or ./data/app.db when none is set, a relative one against
# the WorkingDirectory. If that cannot be established (a relative or default path with no
# WorkingDirectory, a DATABASE_PATH set but empty, a secrets.env the wrapper refuses) nothing is
# run. The database is printed on stderr, and invite.ts is then run on exactly that path with
# the agent's Node. invite.ts never creates or migrates a database, so a wrong path fails.
# Deploy a release that has invite.ts first. Prints one JSON line on stdout: userId, code,
# expiresAt. The code is good for 7 days and for one use; the person enters it in the app under
# "I have a setup code".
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
PLIST="$HOME/Library/LaunchAgents/dev.gym-next.server.plist"
# PLISTBUDDY is only for the test on machines without PlistBuddy.
PB=${PLISTBUDDY:-/usr/libexec/PlistBuddy}
stop() { print -u2 -r -- "invite: $*"; exit 1 }
WRAPPER=$($PB -c 'Print :ProgramArguments:0' "$PLIST")
MAIN=$($PB -c 'Print :ProgramArguments:1' "$PLIST")
[[ $WRAPPER == */scripts/deploy/run-server.sh && $MAIN == */server/src/main.ts ]] ||
  stop "the launchd agent does not start the server through run-server.sh; deploy the server first"
RELEASE=${MAIN%/server/src/main.ts}
[[ -f $RELEASE/server/src/invite.ts ]] ||
  stop "the running release has no invite.ts; deploy the server first"

# The agent's own environment and directory, as launchd gives them to the server. Whatever this
# shell had in DATABASE_PATH is not the server's.
export GYM_NEXT_NODE=$($PB -c 'Print :EnvironmentVariables:GYM_NEXT_NODE' "$PLIST")
unset DATABASE_PATH
if DB=$($PB -c 'Print :EnvironmentVariables:DATABASE_PATH' "$PLIST" 2>/dev/null); then
  export DATABASE_PATH=$DB
fi
WD=$($PB -c 'Print :WorkingDirectory' "$PLIST" 2>/dev/null) || WD=
[[ -z $WD || $WD == /* ]] || stop "the agent's WorkingDirectory ($WD) is not an absolute path"
cd "${WD:-/}"

# Ask the wrapper, which loads secrets.env as it does for the server (and stops here if it
# refuses that file), what DATABASE_PATH the server ends up with, and apply main.ts's own default
# there: ./data/app.db only when the variable is unset. One that is set but empty is not unset:
# the server would be on a temporary database, not on the file at the default path.
DB=$("$WRAPPER" -p 'process.env.DATABASE_PATH ?? "./data/app.db"')
[[ -n $DB ]] ||
  stop "the server's DATABASE_PATH is set but empty, so it is not using a database file; fix the agent's plist or secrets.env"
if [[ $DB != /* ]]; then
  [[ -n $WD ]] ||
    stop "the server's database path ($DB) is relative and the agent has no WorkingDirectory; not guessing which database"
  DB="$WD/${DB#./}"
fi
print -u2 -r -- "invite: database $DB"
# Run with the agent's Node itself, not through the wrapper again: secrets.env has been applied
# once, as it is for the server. A second pass would apply it to its own result, and a path it
# derives from the one it is given would come out as another file than the one just printed.
DATABASE_PATH=$DB "$GYM_NEXT_NODE" "$RELEASE/server/src/invite.ts" "$@"
REMOTE
