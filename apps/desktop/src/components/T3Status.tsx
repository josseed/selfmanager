import type { Detection } from "@/api";
import { Tag } from "@/components/Tag";
import { openExternal } from "@/lib/open";

export function T3Status({ t3 }: { t3: Detection }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {t3.installed ? <Tag tone="ok">{t3.running ? "En ejecución" : "Instalado"}</Tag> : <Tag tone="muted">No instalado</Tag>}
      <span className="text-muted-foreground">
        {t3.installed
          ? <>{t3.running ? "servidor local respondiendo" : "T3 Code no está abierto"}{t3.version ? ` · v${t3.version}` : ""}{t3.detail ? ` · ${t3.detail}` : ""}</>
          : <>Self Manager usa T3 Code para los agentes. Instálalo desde{" "}
              <button type="button" onClick={() => openExternal("https://t3.codes")} className="text-info hover:underline">https://t3.codes</button>.</>}
      </span>
    </div>
  );
}
