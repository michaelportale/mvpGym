#!/bin/zsh
# Runs on the private host: brings the server to the newest main by itself. A deploy installs this
# file as bin/self-update.sh; nothing runs it until it is turned on. From the Mac, use updates.sh.
#
#   self-update.sh on       run it every 5 minutes (launchd: dev.gym-next.updater); ends a pause
#   self-update.sh off      stop that
#   self-update.sh status   is it on, and what did it last do?
#   self-update.sh check    say what a run would do now, and change nothing on the server
#   self-update.sh run      what launchd runs
#
# A run fetches main into its own clone and, when what the server runs has changed, deploys it with
# that commit's own deploy-server.sh (backup, health check, rollback). GitHub never reaches in.
# Nothing from a commit runs here before GitHub's required checks passed on exactly that commit.
# Left to a person: changes to the database schema (a rollback cannot undo them) and to the Node
# version, a live commit that is not on main, and a commit that failed here. While the file
# updates-paused exists nothing happens; deploy-server.sh makes it when somebody deploys anything
# other than the newest main, so that a rollback stays.
#
# updater/github-token (updates.sh token) lets it tell GitHub which commit is live, which the app
# release waits for. Without one the server is still updated.
set -eu
setopt pipefail
zmodload zsh/system

G="$HOME/Library/Application Support/gym-next"
U="$G/updater"
CLONE="$U/repo"
PAUSED="$G/updates-paused"
SERVER_PLIST="$HOME/Library/LaunchAgents/dev.gym-next.server.plist"
JOB=dev.gym-next.updater
JOB_PLIST="$HOME/Library/LaunchAgents/$JOB.plist"
SLUG=michaelportale/mvpGym
TRIES=3
# These three are only for the test.
LOCK_WAIT=${SELF_UPDATE_LOCK_WAIT:-300}
ORIGIN=${SELF_UPDATE_ORIGIN:-https://github.com/$SLUG.git}
NOTIFY=${SELF_UPDATE_NOTIFY:-/usr/bin/osascript}

mode=${1:-}
mkdir -p "$U"
chmod 700 "$U"
# launchd starts jobs with only the system folders. npm comes with the server's own Node.
node=$(${PLISTBUDDY:-/usr/libexec/PlistBuddy} -c 'Print :EnvironmentVariables:GYM_NEXT_NODE' "$SERVER_PLIST" 2>/dev/null) || node=
export PATH="$PATH${node:+:${node:h}}:/opt/homebrew/bin:/usr/local/bin"
# A stalled download ends after 30 seconds, or no later run would start.
export GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=30

# Ends the run. The log and the status get only what is new, not a line every 5 minutes.
finish() { # message
  local last=
  [[ ! -f $U/status ]] || last=$(<"$U/status")
  if [[ $mode == check ]]; then
    print -r -- "update: $1"
  elif [[ ${last#* } != "$1" ]]; then
    print -r -- "$(date -u +%FT%TZ) $1" | tee "$U/status"
  fi
  exit 0
}

# A desktop notification, once for each reason until an update succeeds.
notify_once() { # key message
  [[ $mode == run ]] || return 0
  ! grep -qxF -- "$1" "$U/notified" 2>/dev/null || return 0
  print -r -- "$1" >>"$U/notified"
  "$NOTIFY" -e "display notification \"$2\" with title \"mvpGym server update\"" 2>/dev/null || true
}

by_hand() { # reason
  notify_once "$1" "$1. Deploy it by hand."
  finish "${MAIN:0:7} is not deployed: $1. Deploy it by hand from the Mac: scripts/deploy/ship.sh"
}

passed_checks() { # commit: 0 yes, 1 no or not yet, 2 could not ask
  local answer
  answer=$(curl -fsS -m 20 -H 'Accept: application/vnd.github+json' \
    "https://api.github.com/repos/$SLUG/commits/$1/check-runs?per_page=100") || return 2
  # The two checks the main branch requires. Both names must be there and every run of them good.
  jq -e '[.check_runs[] | select(.app.slug == "github-actions")] as $runs
    | all("check", "guard"; . as $name | [$runs[] | select(.name == $name)]
      | length > 0 and all(.[]; .status == "completed" and .conclusion == "success"))' \
    <<<"$answer" >/dev/null || return 1
}

# How many migrations a commit has. 0 when they cannot be counted. (zsh reads $1:s as a modifier.)
migrations() { git -C "$CLONE" show "${1}:server/src/db.ts" | grep -c '^  migrateToV[0-9]*,$' || true; }

update() {
  local LIVE= HEALTHY= line code=0 tried= count=0 since fd
  [[ ! -e $PAUSED ]] || finish "paused. To go on: scripts/deploy/updates.sh on"
  # Held to the end, so a check by hand and a run never share the clone.
  : >>"$U/run.lock"
  zsystem flock -t 0 "$U/run.lock" || finish "waiting: another run is under way"
  : >>"$G/deploy.lock"
  zsystem flock -t 0 -f fd "$G/deploy.lock" || finish "waiting: another deploy is running"
  zsystem flock -u $fd # deploy-server.sh takes it for itself

  # The clone holds nothing of its own, so a damaged one is thrown away and made again.
  if [[ ! -d $CLONE/.git ]]; then
    rm -rf -- "$CLONE" "$CLONE.new"
    git clone -q --no-checkout "$ORIGIN" "$CLONE.new" || finish "waiting: could not clone $ORIGIN"
    mv "$CLONE.new" "$CLONE"
  fi
  if ! git -C "$CLONE" fetch -q --no-tags origin +refs/heads/main:refs/remotes/origin/main; then
    ! git ls-remote -q "$ORIGIN" refs/heads/main >/dev/null 2>&1 || rm -rf -- "$CLONE"
    finish "waiting: could not fetch main"
  fi
  MAIN=$(git -C "$CLONE" rev-parse origin/main)

  # Since when there has been something to do; removed below when there is not.
  [[ -s $U/behind ]] || date +%s >"$U/behind"
  since=$(<"$U/behind")
  (( $(date +%s) - since < 86400 )) ||
    notify_once "behind $since" "The server has been behind main for a day. See updates.sh status."

  # In the clone, so that a new clone starts with nothing approved and nothing checked out.
  if [[ ! -f $CLONE/.git/approved || $(<"$CLONE/.git/approved") != "$MAIN" ]]; then
    passed_checks "$MAIN" || code=$?
    (( code != 2 )) || finish "waiting: could not ask GitHub about the checks of ${MAIN:0:7}"
    (( code == 0 )) || finish "waiting: the checks of ${MAIN:0:7} have not all passed"
    git -C "$CLONE" checkout -qf --detach "$MAIN" ||
      { rm -rf -- "$CLONE"; finish "waiting: the clone was damaged and is made again"; }
    print -r -- "$MAIN" >"$CLONE/.git/approved"
  fi
  cd "$CLONE"
  export DEPLOY_HOST=local GH_TOKEN_FILE="$U/github-token" # server-state.sh alone reads the token

  for line in ${(f)"$(scripts/deploy/deploy-server.sh --live)"}; do
    case $line in
      "live-commit "*) LIVE=${line#live-commit } ;;
      live-healthy) HEALTHY=1 ;;
    esac
  done
  [[ -n $LIVE ]] || by_hand "cannot tell which commit is live"
  git merge-base --is-ancestor "$LIVE" "$MAIN" 2>/dev/null ||
    by_hand "the live commit ${LIVE:0:7} is not on main"

  # Also puts right a record that a deploy could not write, or that names a release since replaced.
  if [[ $mode == run && -n $HEALTHY && $(scripts/deploy/server-state.sh live 2>/dev/null || true) != "$LIVE" ]]; then
    scripts/deploy/server-state.sh record "$LIVE" 2>/dev/null || true
  fi

  code=0
  scripts/deploy/server-state.sh same "$LIVE" "$MAIN" || code=$?
  if (( code == 0 )); then
    rm -f -- "$U/behind"
    if [[ -z $HEALTHY ]]; then
      notify_once "unhealthy $LIVE" "The server is not healthy on ${LIVE:0:7}."
      finish "the server is not healthy on ${LIVE:0:7}, the newest there is. Look at it by hand"
    fi
    rm -f -- "$U/notified" # so that the next problem is told, even one of the same kind
    finish "up to date: nothing the server runs changed between ${LIVE:0:7} and ${MAIN:0:7}"
  fi
  (( code == 1 )) || by_hand "cannot tell what changed since ${LIVE:0:7}"
  git diff --quiet "$LIVE" "$MAIN" -- .nvmrc || by_hand "it changes the Node version"
  code=$(migrations "$MAIN")
  (( code > 0 && code == $(migrations "$LIVE") )) || by_hand "it changes the database schema"

  [[ ! -s $U/tried ]] || read -r tried count <"$U/tried"
  # Another commit with the same server code would fail the same way.
  [[ -n $tried ]] && scripts/deploy/server-state.sh same "$tried" "$MAIN" || count=0
  (( count < TRIES )) || finish "gave up on the server code of ${MAIN:0:7} after it failed. Merge a fix, or deploy it by hand"
  [[ $mode == run ]] || finish "would deploy ${MAIN:0:7} (${LIVE:0:7} is live)"

  # UNRECORDED: main only goes forward from the live commit here, so an old record does no harm.
  code=0
  FROM=$LIVE UNRECORDED=1 scripts/deploy/deploy-server.sh "$MAIN" || code=$?
  if (( code == 0 )); then
    rm -f -- "$U/behind" "$U/tried" "$U/notified"
    finish "now on ${MAIN:0:7} (was ${LIVE:0:7})"
  fi
  (( code != 75 && code != 76 )) || finish "waiting: another deploy got there first, or updates were paused"
  # A release that was rolled back is not tried again. Anything else may pass, but each try makes a
  # backup, and only 30 are kept.
  count=$(( code == 70 ? TRIES : count + 1 ))
  print -r -- "$MAIN $count" >"$U/tried"
  notify_once "$MAIN failed" "Updating to ${MAIN:0:7} failed. See updates.sh status."
  finish "${MAIN:0:7} failed (try $count of $TRIES). See ~/Library/Logs/gym-next/updater.log"
}

turn_on() {
  local tool
  for tool in git curl jq npm rsync; do
    command -v $tool >/dev/null || { print -r -- "update: $tool is missing on the host"; exit 1; }
  done
  command -v gh >/dev/null && [[ -s $U/github-token ]] ||
    print -r -- "update: without gh and a token GitHub is not told what is live, so app releases will not go on by themselves"
  mkdir -p "$HOME/Library/Logs/gym-next"
  cat >"$JOB_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$JOB</string>
<key>ProgramArguments</key><array>
<string>/bin/zsh</string><string>$G/bin/self-update.sh</string><string>run</string>
</array>
<key>StartInterval</key><integer>300</integer>
<key>AbandonProcessGroup</key><true/>
<key>StandardOutPath</key><string>$HOME/Library/Logs/gym-next/updater.log</string>
<key>StandardErrorPath</key><string>$HOME/Library/Logs/gym-next/updater.log</string>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)/$JOB" 2>/dev/null || true
  launchctl enable "gui/$(id -u)/$JOB"
  # As in deploy-server.sh: right after a bootout launchd can refuse for a moment.
  for _ in {1..10}; do
    if launchctl bootstrap "gui/$(id -u)" "$JOB_PLIST" 2>/dev/null; then
      rm -f -- "$PAUSED" "$U/tried" "$U/notified" "$U/behind"
      print "update: on, every 5 minutes"
      return 0
    fi
    sleep 1
  done
  rm -f -- "$JOB_PLIST" # or launchd would load it at the next login
  print "update: NOT ON: launchd did not take the job. Run it again."
  exit 1
}

# Stopping the job in the middle of a deploy could leave the server stopped. Both locks are held
# until this script ends: a run that has yet to reach the server holds only the first.
no_deploy_running() {
  local lock
  for lock in "$U/run.lock" "$G/deploy.lock"; do
    : >>"$lock"
    zsystem flock -t 0 "$lock" && continue
    print "update: a deploy is running; waiting for it to end"
    zsystem flock -t $LOCK_WAIT "$lock" && continue
    print "update: a deploy is running and does not end. The job is as it was. Look at the server first."
    [[ $mode != off ]] || print "update: updates are paused, so no other deploy starts by itself."
    exit 1
  done
}

case $mode in
  run | check)
    # In a shell of its own: when set -e ends a function, zsh skips the EXIT trap.
    set +e
    (set -e; update)
    code=$?
    set -e
    if (( code != 0 )); then
      notify_once stopped "A run stopped unexpectedly. See updates.sh status."
      finish "stopped unexpectedly. See ~/Library/Logs/gym-next/updater.log"
    fi
    ;;
  on)
    no_deploy_running
    turn_on
    ;;
  off)
    # Stops a run that has not reached the server yet, and holds even if the wait below fails.
    : >"$PAUSED"
    no_deploy_running
    launchctl bootout "gui/$(id -u)/$JOB" 2>/dev/null || true
    launchctl disable "gui/$(id -u)/$JOB"
    rm -f -- "$JOB_PLIST" "$PAUSED"
    print "update: off"
    ;;
  status)
    if ! launchctl print "gui/$(id -u)/$JOB" >/dev/null 2>&1; then print "update: off"
    elif [[ -e $PAUSED ]]; then print "update: on, but paused. To go on: scripts/deploy/updates.sh on"
    else print "update: on"
    fi
    [[ ! -f $U/status ]] || print -r -- "last news: $(<"$U/status")"
    ;;
  *) sed -n '5,9s/^#   //p' "$0" >&2; exit 2 ;;
esac
