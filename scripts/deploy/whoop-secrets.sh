#!/bin/zsh
# Write the WHOOP settings and vault key the server reads, on the private host itself (run it in
# a terminal there, as the user the server runs as). Usage: zsh whoop-secrets.sh
#
# Prompts for the WHOOP client ID and secret with hidden input and never prints a secret. Keeps an
# existing vault key: a new key makes every stored WHOOP token unreadable (owners reconnect). Writes
# ~/Library/Application Support/gym-next/secrets.env, mode 600; the running release's
# run-server.sh loads it at the next restart (deploy-server.sh, or
# launchctl kickstart -k gui/$UID/dev.gym-next.server). Optionally add
# export WHOOP_ALLOWED_LOGINS='login1,login2' to that file to limit WHOOP to those accounts.
#
# In the WHOOP developer dashboard, register the redirect URI $SERVER_URL/v1/whoop/callback, where
# SERVER_URL is the server's private HTTPS address (Tailscale Serve).
set -eu
setopt pipefail

[[ -t 0 ]] || { print -u2 "whoop-secrets: run this in an interactive terminal"; exit 1 }
command -v openssl >/dev/null || { print -u2 "whoop-secrets: openssl is required"; exit 1 }

G="$HOME/Library/Application Support/gym-next"
FILE="$G/secrets.env"
umask 077
mkdir -p "$G"

# The value of NAME in the current file, or nothing. Values are written single-quoted below.
current() {
  [[ -f $FILE ]] || return 0
  sed -n "s/^export $1='\\(.*\\)'\$/\\1/p" "$FILE" | tail -n 1
}

# Values go into a file that zsh sources: allow only characters that need no quoting care.
safe() { [[ $1 =~ '^[A-Za-z0-9._~+/=:-]+$' ]] }

ask_secret() { # NAME prompt
  local value=''
  local keep=$(current "$1")
  while true; do
    if [[ -n $keep ]]; then
      read -rs "value?$2 (Return keeps the current one): "
    else
      read -rs "value?$2: "
    fi
    print
    [[ -z $value && -n $keep ]] && value=$keep
    if [[ -n $value ]] && safe "$value"; then
      typeset -g "$1=$value"
      return 0
    fi
    print -u2 "whoop-secrets: that value is empty or has characters WHOOP does not use; try again"
  done
}

ask_secret WHOOP_CLIENT_ID 'WHOOP client ID'
ask_secret WHOOP_CLIENT_SECRET 'WHOOP client secret'

redirect=$(current WHOOP_REDIRECT_URI)
default=${redirect:-${SERVER_URL:+${SERVER_URL%/}/v1/whoop/callback}}
while true; do
  read -r "WHOOP_REDIRECT_URI?Redirect URI${default:+ [$default]}: "
  WHOOP_REDIRECT_URI=${WHOOP_REDIRECT_URI:-$default}
  if [[ $WHOOP_REDIRECT_URI =~ '^https://[^/?#@]+(/[^?#]*)?/v1/whoop/callback$' ]] &&
    safe "$WHOOP_REDIRECT_URI"; then
    break
  fi
  print -u2 "whoop-secrets: use https://<server address>/v1/whoop/callback"
done

GYM_NEXT_VAULT_KEY=$(current GYM_NEXT_VAULT_KEY)
if [[ -n $GYM_NEXT_VAULT_KEY ]]; then
  print "Keeping the existing vault key."
else
  GYM_NEXT_VAULT_KEY=$(openssl rand -base64 32)
  print "Generated a new vault key."
fi
[[ $GYM_NEXT_VAULT_KEY =~ '^[A-Za-z0-9+/]{43}=$' ]] ||
  { print -u2 "whoop-secrets: the vault key is not 32 bytes of base64"; exit 1 }

# Write beside the target, then rename, so the server never reads a half-written file.
TMP=$(mktemp "$G/.secrets.env.XXXXXX")
trap 'rm -f -- "$TMP"' EXIT
chmod 600 "$TMP"
{
  print -r -- "# gym-next server secrets. Written by whoop-secrets.sh; keep mode 600; never commit."
  # Keep any other settings already in the file.
  if [[ -f $FILE ]]; then
    grep -v -E -e '^# gym-next server secrets\.' \
      -e '^export (WHOOP_CLIENT_ID|WHOOP_CLIENT_SECRET|WHOOP_REDIRECT_URI|GYM_NEXT_VAULT_KEY)=' \
      "$FILE" || true
  fi
  for name in WHOOP_CLIENT_ID WHOOP_CLIENT_SECRET WHOOP_REDIRECT_URI GYM_NEXT_VAULT_KEY; do
    print -r -- "export $name='${(P)name}'"
  done
} >"$TMP"
mv -f -- "$TMP" "$FILE"
trap - EXIT
chmod 600 "$FILE"
print "Wrote $FILE (mode 600). Restart the server to load it."
