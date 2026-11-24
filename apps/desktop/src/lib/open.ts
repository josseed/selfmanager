/** Opens an https link in the default browser (T3 sessions, t3.codes). Only https is allowed. */
export async function openExternal(url: string) {
  if (!url.startsWith("https://")) return;
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer"); // plain browser (vite dev without Tauri)
  }
}
