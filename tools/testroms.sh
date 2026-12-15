#!/bin/sh
# Exports every song of every ROM in tools/testroms.txt, one process per game,
# and prints a summary. Usage: ROM_DIR=... tools/testroms.sh [outDir] [extra cli flags]
cd "$(dirname "$0")/.."
OUT=${1:-out}; shift 2>/dev/null
mkdir -p "$OUT/logs"
grep -v '^#' tools/testroms.txt | while IFS='|' read -r rom game; do
  [ -z "$rom" ] && continue
  log="$OUT/logs/$game.log"
  if node tools/cli.mjs export "$ROM_DIR/$rom" "$game" "$OUT/$game" "$@" > "$log" 2>&1; then status=ok; else status=CRASH; fi
  songs=$(sed -n 's/.*: \([0-9]*\) songs.*/\1/p' "$log" | head -1)
  files=$(sed -n 's/^Wrote \([0-9]*\) files.*/\1/p' "$log")
  empty=$(grep -c '(no output)' "$log")
  msgs=$(grep -c '\[message\]' "$log")
  printf '%-6s songs=%-4s files=%-4s empty=%-4s msgs=%-4s %s\n' "$status" "${songs:-?}" "${files:-?}" "$empty" "$msgs" "$game"
done
