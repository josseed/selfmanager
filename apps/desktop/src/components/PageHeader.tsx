export function PageHeader({ title, meta, children }: { title: string; meta?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b px-6">
      <h1 className="text-[13px] font-medium">{title}</h1>
      {meta && <span className="text-muted-foreground">{meta}</span>}
      <div className="ml-auto flex items-center gap-2">{children}</div>
    </header>
  );
}
