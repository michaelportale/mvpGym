#!/usr/bin/env bash
# Stop: typecheck the parts this branch changes touch (committed or not) and run the tests related
# to the changed files. Exit 2 (with the failure on stderr) sends Claude back to fix it; a missing
# tool never blocks. The full suite stays in `npm run check` and CI.
set -u

root=${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}
command -v jq >/dev/null 2>&1 || { echo '{"systemMessage":"Stop checks skipped: install jq (brew install jq)"}'; exit 0; }

active=$(jq -r '.stop_hook_active // false' 2>/dev/null)

# A failure blocks once per turn. The next stop checks again but only warns, so this cannot loop.
# finish shows the user what still fails or was skipped: stderr stays hidden when a hook exits 0.
warning=""
warn() { echo "$1" >&2; warning="$warning${warning:+; }$1"; }
finish() { [ -z "$warning" ] || jq -cn --arg m "Stop checks: $warning" '{systemMessage: $m}'; exit 0; }

cd "$root" || exit 0
command -v git >/dev/null 2>&1 || { warn "all checks skipped: git is missing"; finish; }
bin="$root/node_modules/.bin"
[ -x "$bin/tsc" ] && [ -x "$bin/vitest" ] || { warn "all checks skipped: run npm install in the repo root"; finish; }

# Changed code files that still exist: everything since the branch left origin/main (commits made
# during the turn and the working tree) plus untracked files. Diffing against HEAD alone would
# skip a change committed before Stop. Without origin/main, fall back to HEAD and say so, since
# commits made during the turn then go unchecked.
if ! base=$(git merge-base HEAD origin/main 2>/dev/null); then
  base=HEAD
  warn "no origin/main merge base, checking uncommitted changes only"
fi
changed=$( { git diff --name-only "$base" 2>/dev/null; git ls-files --others --exclude-standard 2>/dev/null; } |
  grep -E '\.(ts|tsx|js)$' | grep -v '/node_modules/' | sort -u |
  while read -r f; do [ -f "$f" ] && printf '%s\n' "$f"; done)
[ -n "$changed" ] || finish

root_parts=""   # tsc projects at the root: core server scripts mcp
root_files=""   # files for the root vitest
app_files=""    # files for the app's vitest, relative to app/
app_tsc=0
add_part() { case " $root_parts " in *" $1 "*) ;; *) root_parts="$root_parts $1" ;; esac; }
while read -r f; do
  case "$f" in
    core/*)
      # Every other part imports core, so its types must still hold there.
      add_part core; add_part server; add_part scripts; add_part mcp; app_tsc=1
      root_files="$root_files $f" ;;
    server/*) add_part server; root_files="$root_files $f" ;;
    mcp/*) add_part mcp; root_files="$root_files $f" ;;
    scripts/*) add_part scripts; root_files="$root_files $f" ;;
    app/*) app_tsc=1; app_files="$app_files ${f#app/}" ;;
  esac
done <<EOF
$changed
EOF

log=$(mktemp)
trap 'rm -f "$log"' EXIT
summary=""
now() { perl -MTime::HiRes=time -e 'printf "%.1f", time'; }
elapsed() { awk -v a="$1" -v b="$2" 'BEGIN { printf "%.1f", b - a }'; }
step() { # step <label> <dir> <command...>
  local label=$1 dir=$2 start end
  shift 2
  start=$(now)
  if (cd "$dir" && "$@") >"$log" 2>&1; then
    end=$(now); summary="$summary $label $(elapsed "$start" "$end")s;"
  else
    end=$(now)
    {
      echo "Stop check failed: $label ($(elapsed "$start" "$end")s). Last 40 lines:"
      tail -n 40 "$log"
    } >&2
    [ "$active" = true ] || exit 2
    warn "$label still failing, and Claude stopped anyway. Any later checks did not run"
    finish
  fi
}

for p in $root_parts; do step "tsc $p" "$root" "$bin/tsc" -p "$p" --noEmit; done
if [ "$app_tsc" = 1 ]; then
  if [ -x "$root/app/node_modules/.bin/tsc" ]; then
    step "tsc app" "$root/app" ./node_modules/.bin/tsc --noEmit
  else
    warn "app typecheck skipped: run npm install in app/"
  fi
fi
# shellcheck disable=SC2086 # word splitting is the point: one argument per file
[ -n "$root_files" ] && step "vitest related" "$root" "$bin/vitest" related --run --maxWorkers=4 $root_files
if [ -n "$app_files" ]; then
  if [ -x "$root/app/node_modules/.bin/vitest" ]; then
    # shellcheck disable=SC2086
    step "vitest related (app)" "$root/app" ./node_modules/.bin/vitest related --run $app_files
  else
    warn "app tests skipped: run npm install in app/"
  fi
fi

echo "stop checks passed:$summary" >&2
finish
