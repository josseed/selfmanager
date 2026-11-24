/** Opens a link outside the app (T3 sessions, t3.codes). No Tauri opener plugin in the project, so window.open. */
export function openExternal(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}
