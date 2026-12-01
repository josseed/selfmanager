// Pure helpers of the "Uso" screen: number formats and chart geometry.
import type { UsageView } from "@/api";

/** USD with 2 decimals, 3 under ten cents so small calls do not read as $0.00. */
export function formatUsd(v: number | null): string {
  if (v === null) return "—";
  if (v === 0) return "$0.00";
  return `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`;
}

export function formatTokens(n: number | null): string {
  if (n === null) return "—";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} k`.replace(".0 k", " k");
  return `${(n / 1_000_000).toFixed(1)} M`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  const s = Math.round(ms / 1000);
  if (s < 1) return "<1 s";
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 && m < 10 ? ` ${s % 60} s` : ""}`;
  const h = Math.floor(m / 60);
  return `${h} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

/** "~/.claude-trabajo" from "/Users/x/.claude-trabajo"; T3 display names pass through. */
export function accountLabel(account: string | null): string {
  if (!account) return "—";
  if (!account.includes("/")) return account;
  const base = account.split("/").filter(Boolean).pop() ?? account;
  return base.startsWith(".") ? `~/${base}` : base;
}

const PROVIDERS: Record<string, string> = { claude: "Claude Code", codex: "Codex", claudeAgent: "Claude (T3)" };
export const providerLabel = (p: string) => PROVIDERS[p] ?? p;

/** "claude-sonnet-5-5" becomes "sonnet-5-5"; unknown names stay as they are. */
export const modelLabel = (m: string | null) => (m ? m.replace(/^claude-/, "") : "—");

/** Bar heights as 0..1 of the tallest day (0 when everything is 0). */
export function barScale(days: UsageView["byDay"]): { max: number; ratio: (cost: number) => number } {
  const max = days.reduce((m, d) => Math.max(m, d.costUsd), 0);
  return { max, ratio: (c) => (max > 0 ? c / max : 0) };
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** "10 jun" from "2026-06-10" (the date is already local, so no timezone shifts). */
export function dayLabel(date: string): string {
  const [, m, d] = date.split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ""}`.trim();
}
