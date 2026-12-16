export function T3ReplyOptions({ autoSend, callbacks, onSend, onCallbacks }: {
  autoSend: boolean; callbacks: boolean; onSend: (v: boolean) => void; onCallbacks: (v: boolean) => void;
}) {
  return (
    <div className="grid gap-2 rounded-md border p-3 text-xs">
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={autoSend} onChange={e => onSend(e.target.checked)} />
        Enviar el borrador automáticamente al hilo original
      </label>
      {autoSend && <p className="text-muted-foreground">Se usará la identidad predeterminada sin pedir confirmación{callbacks ? ", también en los seguimientos" : ""}.</p>}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={callbacks} onChange={e => onCallbacks(e.target.checked)} />
        Recibir avances y seguimientos desde T3
      </label>
      {callbacks && <p className="text-muted-foreground">T3 podrá avisarte, proponer respuestas y pedir que se retome esta sesión. Indica el skill y las acciones permitidas en la instrucción.</p>}
    </div>
  );
}
