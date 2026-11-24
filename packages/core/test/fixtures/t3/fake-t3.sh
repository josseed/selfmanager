#!/bin/sh
# Fake `t3` CLI for tests. $FAKE_T3_SHOW picks the show fixture, $FAKE_T3_STDIN/LOG capture input.
D="$(dirname "$0")"
if [ -n "$FAKE_T3_LOG" ]; then printf '%s\n' "$*" >> "$FAKE_T3_LOG"; fi
case "$1 $2" in
  "thread list") cat "$D/list.json" ;;
  "thread show") cat "$D/${FAKE_T3_SHOW:-show-done}.json" ;;
  "thread start"|"thread send")
    if [ -n "$FAKE_T3_FAIL" ]; then echo "boom: proyecto no encontrado" >&2; exit 1; fi
    if [ -n "$FAKE_T3_STDIN" ]; then cat > "$FAKE_T3_STDIN"; else cat >/dev/null; fi
    echo '{"threadId":"thread-1","projectId":"proj-1"}' ;;
  *) echo "unknown" >&2; exit 2 ;;
esac
