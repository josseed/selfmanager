import type { KeyboardEvent as ReactKeyboardEvent } from "react";

type AnyKeyEvent = ReactKeyboardEvent | KeyboardEvent;

/** ⌘↵ / Ctrl↵ (never while an IME is composing). */
export function isSubmitShortcut(e: AnyKeyEvent): boolean {
  if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return false;
  const native = (e as ReactKeyboardEvent).nativeEvent as KeyboardEvent | undefined;
  return !(native?.isComposing ?? (e as KeyboardEvent).isComposing);
}

/** onKeyDown handler that runs `fn` on ⌘↵ / Ctrl↵ when `enabled`. Always swallows the shortcut. */
export function onSubmitShortcut(fn: () => void, enabled = true) {
  return (e: ReactKeyboardEvent) => {
    if (!isSubmitShortcut(e)) return;
    e.preventDefault();
    if (enabled) fn();
  };
}
