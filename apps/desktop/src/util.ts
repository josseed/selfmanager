export function ago(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  if (mins < 1) return "ahora";
  if (mins < 60) return `hace ${mins} min`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `hace ${h} h`;
  return `hace ${Math.floor(h / 24)} d`;
}

export function kindMark(kind: string): string {
  return kind === "slack" ? "S" : kind === "discord" ? "D" : kind === "google" ? "@" : (kind[0] ?? "?").toUpperCase();
}

export function kindLabel(kind: string): string {
  return kind === "slack" ? "Slack" : kind === "discord" ? "Discord" : kind === "google" ? "Google" : kind;
}
