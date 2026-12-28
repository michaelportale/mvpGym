#!/bin/zsh
# Control, from the Mac, how the server updates itself (self-update.sh on the host).
# Usage: scripts/deploy/updates.sh on | off | status | check
#        scripts/deploy/updates.sh token   (asks for the GitHub token and stores it on the host)
# Reads DEPLOY_HOST from .deploy.env, as deploy-server.sh does.
set -eu
setopt pipefail
cd "${0:A:h:h:h}"
[[ -f .deploy.env ]] && source ./.deploy.env
: "${DEPLOY_HOST:?set DEPLOY_HOST in .deploy.env}"

on_host() { if [[ $DEPLOY_HOST == local ]]; then /bin/sh -c "$*"; else ssh "$DEPLOY_HOST" "$@"; fi }

case "$#:${1:-}" in
  1:on | 1:off | 1:status | 1:check)
    on_host "f=~/'Library/Application Support/gym-next/bin/self-update.sh'; [ -f \"\$f\" ] ||
      { echo 'updates: not on the host yet; run scripts/deploy/deploy-server.sh first'; exit 1; }; zsh \"\$f\" $1"
    ;;
  1:token)
    read -rs "token?GitHub token (hidden): "
    print
    [[ $token =~ '^github_pat_[A-Za-z0-9_]+$' ]] ||
      { print -u2 "updates: that is not a fine-grained token (github_pat_...)"; exit 1; }
    # Through standard input, so the token is in no command line.
    print -r -- "$token" | on_host "umask 077; d=~/'Library/Application Support/gym-next/updater'
      mkdir -p \"\$d\" && cat >\"\$d/github-token.new\" && mv \"\$d/github-token.new\" \"\$d/github-token\""
    print "updates: token stored on the host"
    ;;
  *) sed -n '3,4s/^# *//p' "$0" >&2; exit 2 ;;
esac
