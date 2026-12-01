import { Bot, ChartNoAxesColumn, Inbox, Radar, Settings, type LucideIcon } from "lucide-react";

export type View = "ahora" | "monitores" | "agentes" | "uso" | "ajustes";

export const VIEWS: { id: View; label: string; icon: LucideIcon }[] = [
  { id: "ahora", label: "Ahora", icon: Inbox },
  { id: "monitores", label: "Monitores", icon: Radar },
  { id: "agentes", label: "Agentes", icon: Bot },
  { id: "uso", label: "Uso", icon: ChartNoAxesColumn },
  { id: "ajustes", label: "Ajustes", icon: Settings },
];
