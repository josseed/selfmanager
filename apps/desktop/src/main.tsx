import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./index.css";

// Follow the system theme; ?theme=light|dark forces one (handy for screenshots).
const forced = new URLSearchParams(window.location.search).get("theme");
const mq = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => {
  const dark = forced === "dark" || (forced !== "light" && mq.matches);
  document.documentElement.classList.toggle("dark", dark);
};
applyTheme();
mq.addEventListener("change", applyTheme);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider delayDuration={300}>
      <App />
    </TooltipProvider>
  </StrictMode>,
);
