// Thin wrappers over the Tauri plugins. In a plain browser (vite dev) there is no Tauri: every
// call is then a no-op and `inTauri()` is false.
export const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let permission: Promise<boolean> | null = null;

/** Asks for notification permission once (at the first notice), never at startup. */
function allowed(): Promise<boolean> {
  permission ??= (async () => {
    try {
      const n = await import("@tauri-apps/plugin-notification");
      if (await n.isPermissionGranted()) return true;
      return (await n.requestPermission()) === "granted";
    } catch {
      return false;
    }
  })();
  return permission;
}

/** Shows native notifications. Resolves true when the batch was handled (shown or deliberately skipped). */
export async function notify(items: { title: string; body: string }[]): Promise<boolean> {
  if (!inTauri()) return false;
  const ok = await allowed();
  if (ok) {
    const { sendNotification } = await import("@tauri-apps/plugin-notification");
    // Clicking a notification activates the app, which brings the window forward. The plugin
    // has no click callback on desktop (onAction is mobile-only), so the item is not preselected.
    for (const n of items) sendNotification({ title: n.title, body: n.body });
  }
  return true; // denied: drop them anyway instead of asking again on every poll
}

export async function setBadge(count: number) {
  if (!inTauri()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("set_badge", { count });
  } catch {
    /* cosmetic */
  }
}

export async function autostartEnabled(): Promise<boolean | null> {
  if (!inTauri()) return null;
  try {
    return await (await import("@tauri-apps/plugin-autostart")).isEnabled();
  } catch {
    return null;
  }
}

export async function setAutostart(on: boolean): Promise<boolean | null> {
  if (!inTauri()) return null;
  const a = await import("@tauri-apps/plugin-autostart");
  if (on) await a.enable();
  else await a.disable();
  return a.isEnabled();
}
