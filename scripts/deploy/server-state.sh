#!/bin/bash
# Which commit the live server runs, as recorded on GitHub, so that release.yml can tell whether the
# server can take a new app without reaching it. The record is a GitHub deployment in the environment
# "server", written from the Mac (its gh sign-in) by deploy-server.sh after its health check, and by
# ship.sh. It is public and holds the commit and the time, never the server's address.
#
#   server-state.sh ready <commit>         can the live server take the app of this commit?
#   server-state.sh wait <commit> <min>    the same, asking again until it can or the time is up
#   server-state.sh live                   print the recorded commit
#   server-state.sh record <commit>        the server is healthy on this commit
#   server-state.sh forget                 a deploy is starting: trust no commit until the next record
#   server-state.sh same <live> <commit>   is what the server runs the same in both? 1: no, 2: unknown
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
API='repos/{owner}/{repo}/deployments' # gh fills in the repository
say() { echo "server: $*" >&2; }
# The host keeps its token in a file (self-update.sh), so that only this script holds it and not npm
# or the backup, which run in the same deploy.
if [[ -z ${GH_TOKEN:-} && -s ${GH_TOKEN_FILE:-} ]]; then
  GH_TOKEN=$(<"$GH_TOKEN_FILE")
  export GH_TOKEN
fi
usage() { sed -n '7,12s/^#   //p' "$0" >&2; exit 2; }

post() { gh api -X POST "$1" --input - "${@:2}"; }

# "<id> <commit>" of the newest record, or nothing.
newest() { gh api "$API?environment=server&per_page=1" --jq '.[0] // empty | "\(.id) \(.sha)"'; }

live() {
  local record state
  record=$(newest) || { say "could not read the record on GitHub"; return 1; }
  [[ -n $record ]] || { say "no live commit has been recorded yet"; return 1; }
  state=$(gh api "$API/${record% *}/statuses?per_page=1" --jq '.[0].state // empty') ||
    { say "could not read the record on GitHub"; return 1; }
  [[ $state == success ]] ||
    { say "the last deploy, after ${record#* }, did not finish or was not recorded"; return 1; }
  echo "${record#* }"
}

# Fails when what the server runs differs and when git cannot compare. Tests are in a release but
# never run there. deploy-server.sh is not in one, but decides what is and how it starts.
same() { # live, commit
  local paths=() path list
  git cat-file -e "$1^{commit}" 2>/dev/null || return 2
  list=$("$HERE/deploy-server.sh" --paths) || return 2
  while read -r path; do paths+=("$path"); done <<<"$list"
  [[ -n ${paths[0]} ]] || return 2
  git diff --quiet "$1" "$2" -- "${paths[@]}" scripts/deploy/deploy-server.sh \
    ':(exclude,glob)**/*.test.ts'
}

ready() { # commit
  local live code=0
  if ! live=$(live); then
    :
  # A checkout made before the deploy may not have the commit yet.
  elif ! git cat-file -e "$live^{commit}" 2>/dev/null &&
    ! git fetch -q --no-tags origin "$live" 2>/dev/null; then
    say "the live commit ${live:0:7} is not in this repository"
  # A server newer than the app is fine: phones keep an older app for days after every deploy.
  elif git merge-base --is-ancestor "$1" "$live"; then
    say "ready: it runs ${live:0:7}, which includes ${1:0:7}"
    return 0
  else
    same "$live" "$1" || code=$?
    (( code )) || { say "ready: nothing it runs changed between ${live:0:7} and ${1:0:7}"; return 0; }
    (( code > 1 )) && say "could not compare ${live:0:7} with ${1:0:7}"
    (( code == 1 )) && say "it runs ${live:0:7}, and ${1:0:7} changes what it runs"
  fi
  say "NOT READY for ${1:0:7}. Update it first, on the Mac: scripts/deploy/deploy-server.sh"
  return 1
}

# Asks twice a minute. Only the first and last answers are printed.
wait_ready() { # commit, minutes
  local left=$(( $2 * 2 ))
  ready "$1" && return 0
  say "waiting up to $2 minutes for a deploy"
  while (( left-- > 0 )); do
    sleep 30
    if ready "$1" 2>/dev/null; then break; fi
  done
  ready "$1"
}

case ${1:-}:$# in
  wait:3) wait_ready "$2" "$3" ;;
  live:1) live ;;
  ready:2) ready "$2" ;;
  same:3) same "$2" "$3" ;;
  forget:1)
    record=$(newest) || exit 1
    [[ -z $record ]] || post "$API/${record% *}/statuses" --silent <<<'{"state":"inactive"}'
    ;;
  record:2)
    # required_contexts is empty because this reports a deploy that has happened.
    id=$(post "$API" --jq .id <<<"{\"ref\":\"$2\",\"environment\":\"server\",\"auto_merge\":false,\"required_contexts\":[],\"description\":\"The live server\"}")
    post "$API/$id/statuses" --silent <<<'{"state":"success"}'
    ;;
  *) usage ;;
esac
