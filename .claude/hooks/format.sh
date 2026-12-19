#!/usr/bin/env bash
# PostToolUse (Edit|Write|MultiEdit): format the edited file with the repo's Biome.
# Formatting must never block an edit, so every path exits 0.
set -u

root=${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}
command -v jq >/dev/null 2>&1 || { echo "format hook: install jq (brew install jq) to format edits" >&2; exit 0; }

file=$(jq -r '.tool_input.file_path // empty' 2>/dev/null) || exit 0
[ -n "$file" ] || exit 0

case "$file" in
  "$root"/*) ;;
  *) exit 0 ;;
esac
case "$file" in
  */node_modules/*) exit 0 ;;
  *.ts | *.tsx | *.js | *.json) ;;
  *) exit 0 ;;
esac
[ -f "$file" ] || exit 0

biome="$root/node_modules/.bin/biome"
[ -x "$biome" ] || { echo "format hook: run npm install in the repo root to get Biome" >&2; exit 0; }

# Biome skips files its config ignores (catalogue JSON, generated app folders) and says so; that is fine.
(cd "$root" && "$biome" format --write "$file" >/dev/null 2>&1)
exit 0
