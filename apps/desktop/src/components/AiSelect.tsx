import { Select } from "@/components/ui/field";
import type { AiChoice, AppState } from "@/api";

type Ai = AppState["ai"];

const enc = (c: AiChoice | null) => (c ? `${c.provider}|${c.account}` : "");
const dec = (v: string): AiChoice | null => {
  const i = v.indexOf("|");
  return i < 0 ? null : { provider: v.slice(0, i) as AiChoice["provider"], account: v.slice(i + 1) };
};

/** Human label of a choice, e.g. "Claude Code · work". */
export function choiceLabel(ai: Ai, c: AiChoice | null): string {
  if (!c) return "Ninguna";
  const p = ai.providers.find((x) => x.provider === c.provider);
  const a = p?.accounts.find((x) => x.account === c.account);
  return `${p?.displayName ?? c.provider} · ${a?.label ?? c.account}`;
}

/** Select of every account of every installed provider. `inherit` adds "Usar la de la app (…)"; otherwise "Ninguna". */
export function AiSelect({ ai, value, onChange, inherit, disabled, label }: {
  ai: Ai; value: AiChoice | null; onChange: (c: AiChoice | null) => void; inherit?: boolean; disabled?: boolean; label: string;
}) {
  const installed = ai.providers.filter((p) => p.installed);
  return (
    <Select className="w-[280px] max-w-full" aria-label={label} disabled={disabled} value={enc(value)} onChange={(e) => onChange(dec(e.target.value))}>
      <option value="">{inherit ? `Usar la de la app (${choiceLabel(ai, ai.appDefault)})` : "Ninguna"}</option>
      {installed.map((p) => (
        <optgroup key={p.provider} label={p.displayName}>
          {p.accounts.map((a) => (
            <option key={a.account} value={enc({ provider: p.provider, account: a.account })} disabled={!a.loggedIn}>
              {`${p.displayName} · ${a.label}${a.loggedIn ? "" : " (sin sesión)"}`}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  );
}

/** Hint about accounts without a session, with the command to log in. */
export function AiLoginHint({ ai }: { ai: Ai }) {
  const out = ai.providers.filter((p) => p.installed && p.accounts.some((a) => !a.loggedIn));
  if (out.length === 0) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Para usar una cuenta sin sesión, ejecuta {out.map((p) => (p.provider === "claude" ? "claude" : "codex login")).join(" o ")} con esa carpeta de configuración.
    </p>
  );
}
