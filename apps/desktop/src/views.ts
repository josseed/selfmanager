import { Bot, Inbox, Radar, Settings, type LucideIcon } from "lucide-react";

export type View = "ahora" | "monitores" | "agentes" | "ajustes";

export const VIEWS: { id: View; label: string; icon: LucideIcon }[] = [
  { id: "ahora", label: "Ahora", icon: Inbox },
  { id: "monitores", label: "Monitores", icon: Radar },
  { id: "agentes", label: "Agentes", icon: Bot },
  { id: "ajustes", label: "Ajustes", icon: Settings },
];
