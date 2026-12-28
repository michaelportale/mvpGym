#!/bin/bash
# One TestFlight upload per commit, whoever builds it: ship.sh on the Mac or release.yml on GitHub.
# Before building, each claims the commit by creating the tag testflight/<commit> on origin, which
# only one of them can. The tag's message says who is building it and, after the upload, which build
# it became. It is public, so it holds no machine name or address.
#
#   upload-claim.sh check <commit>                  is it free? Changes nothing.
#   upload-claim.sh claim <commit> <who>            claim it; prints the claim's ID
#   upload-claim.sh holds <commit> <id>             does this claim still stand? 1: no, 2: unknown
#   upload-claim.sh uploaded <commit> <id> <what>   turn the claim into the record of the upload
#   upload-claim.sh release <commit> <id>           give it up, after a failed build
#
# check and claim exit with 3 when this commit or a newer one is already uploaded, 4 when somebody
# is building it, and 1 when origin cannot be read or written.
set -euo pipefail

usage() { sed -n '7,11s/^#   //p' "$0" >&2; exit 2; }
(( $# >= 2 )) || usage
command=$1 sha=$2 id=${3:-}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || usage
ref=refs/tags/testflight/$sha

say() { echo "claim: $*" >&2; }

# Prints the ID of a new tag object. The random part keeps two claims made in the same second apart.
tag_object() { # message
  printf 'object %s\ntype commit\ntag testflight/%s\ntagger mvpGym release <noreply@github.com> %s +0000\n\n%s\n\nclaim %s%s%s\n' \
    "$sha" "$sha" "$(date +%s)" "$1" "$RANDOM" "$RANDOM" "$RANDOM" | git mktag
}

check() {
  local all found other name note
  all=$(git ls-remote origin 'refs/tags/testflight/*') || { say "could not read origin"; return 1; }
  found=
  while read -r other name; do
    [[ -n $name && $name != *'^{}' ]] || continue
    if [[ $name == "$ref" ]]; then
      found=$other
    # Uploading older code now would give it the higher build number, so testers would go back to it.
    elif git merge-base --is-ancestor "$sha" "${name##*/}" 2>/dev/null; then
      note=${name##*/}
      say "a newer commit, ${note:0:7}, is already uploaded or being built, so ${sha:0:7} is not needed"
      return 3
    fi
  done <<<"$all"
  [[ -n $found ]] || return 0
  git fetch -q --no-tags origin "$ref" || { say "could not read origin"; return 1; }
  note=$(git cat-file tag "$found" | sed '1,/^$/d' | head -1)
  say "${sha:0:7}: $note"
  if [[ $note == "uploaded "* ]]; then
    say "to upload the same commit again: git push origin :$ref"
    return 3
  fi
  say "if nothing is building it any more, look for the build in App Store Connect, then free it: git push origin :$ref"
  return 4
}

case $command in
  check) check ;;
  claim)
    [[ -n $id ]] || usage
    check
    new=$(tag_object "building since $(date -u '+%Y-%m-%d %H:%M UTC') by $id")
    # The empty lease makes this fail if the tag appeared since the check.
    if ! git push -q --force-with-lease="$ref:" origin "$new:$ref" >&2; then
      check
      say "could not write to origin"
      exit 1
    fi
    echo "$new"
    ;;
  holds)
    [[ -n $id ]] || usage
    now=$(git ls-remote origin "$ref") || exit 2
    [[ ${now%%[[:space:]]*} == "$id" ]]
    ;;
  uploaded)
    [[ -n $id && -n ${4:-} ]] || usage
    # No "+" before the tag: it would push over somebody else's claim, whatever the lease says.
    git push -q --force-with-lease="$ref:$id" origin "$(tag_object "$4"):$ref" >&2
    ;;
  release)
    [[ -n $id ]] || usage
    git push -q --force-with-lease="$ref:$id" origin ":$ref" >&2
    ;;
  *) usage ;;
esac
