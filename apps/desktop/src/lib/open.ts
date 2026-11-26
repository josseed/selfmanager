import { api } from "../api";

/**
 * Opens an https link: first through the core (native T3 Code / Slack app when installed,
 * otherwise the default browser); if the core call fails, falls back to the Tauri opener.
 */
export async function openExternal(url: string) {
  if (!url.startsWith("https://")) return;
  try {
    await api.open(url);
    return;
  } catch {
    /* core unavailable: fall back below */
  }
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer"); // plain browser (vite dev without Tauri)
  }
}
