#!/bin/sh
# Fake `t3` CLI for tests. $FAKE_T3_SHOW picks the default show fixture, $FAKE_T3_STDIN/LOG capture input.
# `thread list --project X` reads list-X.json (proj-1 falls back to list.json, others to []);
# `thread show ID` reads show-ID.json when it exists.
D="$(dirname "$0")"
if [ -n "$FAKE_T3_LOG" ]; then printf '%s\n' "$*" >> "$FAKE_T3_LOG"; fi
case "$1 $2" in
  "thread list")
    if [ -f "$D/list-$4.json" ]; then cat "$D/list-$4.json"
    elif [ "$4" = "proj-1" ]; then cat "$D/list.json"
    else echo '[]'; fi ;;
  "thread show")
    if [ -f "$D/show-$3.json" ]; then cat "$D/show-$3.json"; else cat "$D/${FAKE_T3_SHOW:-show-done}.json"; fi ;;
  "thread start"|"thread send")
    if [ -n "$FAKE_T3_FAIL" ]; then echo "boom: proyecto no encontrado" >&2; exit 1; fi
    if [ "$2" = "start" ]; then
      case "$*" in *"--model "*) ;; *) echo "Pass modelSelection: the project has no default model." >&2; exit 1 ;; esac
    fi
    if [ -n "$FAKE_T3_STDIN" ]; then cat > "$FAKE_T3_STDIN"; else cat >/dev/null; fi
    echo '{"threadId":"thread-1","projectId":"proj-1"}' ;;
  *) echo "unknown" >&2; exit 2 ;;
esac
