import { useState } from "react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/field";

export const SPACE_COLORS = ["#5e6ad2", "#1a7f4b", "#c2570c", "#d4452f", "#0e8fa8", "#8a4fd6", "#5f636b"];

export interface SpaceDraft { name: string; letter: string; color: string }

/** Name + letter + color. The letter follows the name until the user edits it. */
export function SpaceFields({ value, onChange, autoFocus }: { value: SpaceDraft; onChange: (v: SpaceDraft) => void; autoFocus?: boolean }) {
  const [letterTouched, setLetterTouched] = useState(value.letter !== "" && value.letter !== (value.name.trim()[0] ?? "").toUpperCase());
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
          Nombre
          <Input
            autoFocus={autoFocus}
            value={value.name}
            placeholder="Trabajo"
            onChange={(e) => {
              const name = e.target.value;
              onChange({ ...value, name, letter: letterTouched ? value.letter : (name.trim()[0] ?? "").toUpperCase() });
            }}
          />
        </label>
        <label className="flex w-16 flex-col gap-1 text-xs text-muted-foreground">
          Letra
          <Input
            value={value.letter}
            maxLength={1}
            className="text-center uppercase"
            onChange={(e) => {
              setLetterTouched(true);
              onChange({ ...value, letter: e.target.value.slice(0, 1).toUpperCase() });
            }}
          />
        </label>
      </div>
      <div className="flex items-center gap-2" role="radiogroup" aria-label="Color">
        <span className="mr-1 text-xs text-muted-foreground">Color</span>
        {SPACE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={value.color === c}
            aria-label={c}
            onClick={() => onChange({ ...value, color: c })}
            className={cn("size-5 rounded-full outline-none ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring", value.color === c && "ring-2 ring-foreground/60")}
            style={{ background: c }}
          />
        ))}
      </div>
    </div>
  );
}
