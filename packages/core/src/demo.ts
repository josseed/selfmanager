import type { Item } from "./model";
import type { Store } from "./store";

const ago = (now: Date, minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

/** Fake data for screenshots, tests and trying the app without connecting anything. */
export function seedDemo(store: Store, now = new Date()) {
  const work = store.put("space", { id: "work", name: "Trabajo", letter: "T", color: "#2F5BD3", order: 0 });
  store.put("space", { id: "personal", name: "Personal", letter: "P", color: "#1F7A4D", order: 1 });

  const slack = store.put("account", { id: "acc-slack", spaceId: work.id, kind: "slack", name: "Acme" });
  const discord = store.put("account", { id: "acc-discord", spaceId: work.id, kind: "discord", name: "Comunidad Acme" });
  const mail = store.put("account", { id: "acc-mail", spaceId: work.id, kind: "google", name: "tu@acme.example" });
  const support = store.put("account", { id: "acc-support", spaceId: work.id, kind: "google", name: "soporte@acme.example" });
  store.put("account", { id: "acc-mail-p", spaceId: "personal", kind: "google", name: "tu@personal.example" });

  const places = [
    { id: "pl-pagos", accountId: slack.id, name: "#soporte-pagos", kind: "channel" as const },
    { id: "pl-alertas", accountId: slack.id, name: "#pagos-alertas", kind: "channel" as const },
    { id: "pl-bugs", accountId: discord.id, name: "#reportes-de-bugs", kind: "channel" as const },
    { id: "pl-support", accountId: support.id, name: "Bandeja", kind: "inbox" as const },
    { id: "pl-incidentes", accountId: slack.id, name: "#incidentes", kind: "channel" as const },
  ];
  places.forEach((p) => store.put("place", p));

  store.put("monitor", {
    id: "mon-pagos", spaceId: work.id, name: "Soporte de pagos", notify: true,
    placeIds: ["pl-pagos", "pl-alertas", "pl-bugs", "pl-support"],
    rule: "Es trabajo para mí:\n- Bugs en cobros, reembolsos o facturas\n- Clientes que no pueden pagar\n\nNo es para mí:\n- Dudas de uso que soporte ya sabe responder",
  });
  store.put("monitor", {
    id: "mon-incidentes", spaceId: work.id, name: "Incidentes", notify: true, placeIds: ["pl-incidentes"],
    rule: "Es trabajo para mí:\n- Incidentes en pagos o login\n\nNo es para mí:\n- Alertas ya reconocidas",
  });

  store.put("agentProject", { id: "t3-pagos", adapter: "t3", name: "pagos-api", path: "~/code/acme/pagos-api", spaceId: work.id });
  store.put("agentProject", { id: "t3-web", adapter: "t3", name: "web-app", path: "~/code/acme/web-app", spaceId: work.id });
  store.put("agentProject", { id: "t3-blog", adapter: "t3", name: "blog", path: "~/personal/blog", spaceId: "personal" });

  const sessions = [
    { id: "s1", projectId: "t3-pagos", title: "Migrar auth a OAuth", status: "waiting" as const, lastMessage: "¿Uso refresh tokens rotativos o fijos?", updatedAt: ago(now, 8) },
    { id: "s2", projectId: "t3-web", title: "Test flaky en checkout", status: "working" as const, lastMessage: "Corriendo la suite 20 veces para reproducir…", updatedAt: ago(now, 4) },
    { id: "s3", projectId: "t3-pagos", title: "¿Cupones listos para el 3?", status: "working" as const, lastMessage: "Revisando el PR de cupones y los tests", updatedAt: ago(now, 2) },
    { id: "s4", projectId: "t3-pagos", title: "Integrar pasarela de pagos", status: "done" as const, lastMessage: "Listo. Cambié 12 archivos y agregué pruebas de reembolso.", updatedAt: ago(now, 40) },
  ];
  sessions.forEach((s) => store.put("agentSession", { ...s, adapter: "t3", url: "https://app.t3.codes/" }));
  store.put("agentSession", {
    id: "s5", adapter: "t3", projectId: "t3-blog", title: "Migrar el blog a Astro", status: "done", url: "https://app.t3.codes/",
    lastMessage: "Listo el layout base y las rutas de posts.", updatedAt: ago(now, 600),
  });

  // Topics of the Agentes canvas (what the AI would have produced).
  const areas = [
    { id: "ar-pagos", spaceId: work.id, name: "Pagos y acceso", color: "#5e9cf0", pinned: false },
    { id: "ar-calidad", spaceId: work.id, name: "Calidad del checkout", color: "#4cb782", pinned: false },
    { id: "ar-soporte", spaceId: work.id, name: "Soporte y operación", color: "#a78bfa", pinned: true },
    { id: "ar-personal", spaceId: "personal", name: "Proyectos personales", color: "#f0b35e", pinned: false },
  ];
  areas.forEach((a) => store.put("area", { ...a, nameByUser: false, createdAt: ago(now, 1000) }));
  const areaOfTopic: Record<string, string> = { "tp-auth": "ar-pagos", "tp-calidad": "ar-calidad", "tp-blog": "ar-personal" };
  const topics = [
    { id: "tp-auth", spaceId: work.id, name: "Autenticación y pagos", summary: "Migración a OAuth y la nueva pasarela de pagos, con pruebas de reembolso.", x: 0, y: 0 },
    { id: "tp-calidad", spaceId: work.id, name: "Calidad del checkout", summary: "Tests intermitentes y revisión del PR de cupones.", x: 290, y: 0 },
    { id: "tp-blog", spaceId: "personal", name: "Blog personal", summary: "Migración del blog a Astro.", x: 0, y: 0 },
  ];
  topics.forEach((t) => store.put("topic", { ...t, pinned: false, nameByUser: false, createdAt: ago(now, 1000), areaId: areaOfTopic[t.id] }));
  const digests = [
    { id: "s1", projectId: "t3-pagos", summary: "Decide cómo rotar los refresh tokens al migrar a OAuth.", keywords: ["oauth", "tokens"], area: "autenticación" },
    { id: "s2", projectId: "t3-web", summary: "Reproduce un test intermitente del checkout.", keywords: ["tests", "checkout"], area: "checkout" },
    { id: "s3", projectId: "t3-pagos", summary: "Revisa el PR de cupones y sus tests.", keywords: ["cupones", "pr"], area: "cupones" },
    { id: "s4", projectId: "t3-pagos", summary: "Integró la pasarela de pagos con pruebas de reembolso.", keywords: ["pasarela", "reembolsos"], area: "pagos" },
    { id: "s5", projectId: "t3-blog", summary: "Montó el layout base y las rutas de posts en Astro.", keywords: ["astro", "blog"], area: "sitio" },
  ];
  digests.forEach((d) => {
    const sess = store.get("agentSession", d.id)!;
    store.put("sessionDigest", { ...d, spaceId: d.projectId === "t3-blog" ? "personal" : work.id, sessionUpdatedAt: sess.updatedAt });
  });
  const placed: [string, string][] = [["s1", "tp-auth"], ["s4", "tp-auth"], ["s2", "tp-calidad"], ["s3", "tp-calidad"], ["s5", "tp-blog"]];
  placed.forEach(([id, topicId]) => store.put("sessionTopic", { id, topicId, spaceId: topicId === "tp-blog" ? "personal" : work.id, manual: false }));

  // Older sessions with their analysis (Ola 5): what the analysis threads would have produced.
  const old = [
    { id: "s6", title: "Probar feature flags en checkout", topic: "tp-calidad", days: 4, summary: "Prueba de feature flags para el checkout nuevo.", area: "checkout" },
    { id: "s7", title: "Refactor del cliente HTTP", topic: "tp-auth", days: 12, summary: "Refactor del cliente HTTP compartido.", area: "pagos" },
    { id: "s8", title: "Revisar logs de reembolsos", topic: "tp-auth", days: 6, summary: "Revisión de logs de reembolsos fallidos.", area: "pagos" },
  ];
  old.forEach((o) => {
    const updatedAt = ago(now, o.days * 1440);
    const projectId = o.topic === "tp-calidad" ? "t3-web" : "t3-pagos";
    store.put("agentSession", {
      id: o.id, adapter: "t3", projectId, title: o.title, status: "done", url: "https://app.t3.codes/",
      lastMessage: "Dejé el trabajo a medias.", updatedAt,
    });
    store.put("sessionDigest", { id: o.id, spaceId: work.id, projectId, sessionUpdatedAt: updatedAt, summary: o.summary, keywords: [o.area], area: o.area });
    store.put("sessionTopic", { id: o.id, topicId: o.topic, spaceId: work.id, manual: false });
  });
  store.put("analysisRun", {
    id: "run-demo-1", spaceId: work.id, topicId: "tp-auth", threadId: "th-demo-1", url: "https://app.t3.codes/", status: "done",
    sessionIds: ["s7", "s8"], startedAt: ago(now, 120), finishedAt: ago(now, 110), error: null,
    topicSummary: "La migración a OAuth avanza; quedan un refactor sin uso y una revisión de reembolsos sin cerrar.",
  });
  store.put("analysisRun", {
    id: "run-demo-2", spaceId: work.id, topicId: "tp-calidad", threadId: "th-demo-2", url: "https://app.t3.codes/", status: "done",
    sessionIds: ["s6"], startedAt: ago(now, 100), finishedAt: ago(now, 95), error: null,
    topicSummary: "El checkout tiene un experimento con feature flags que nadie retomó.",
  });
  const analyses = [
    { id: "s7", topicId: "tp-auth", runId: "run-demo-1", verdict: "innecesaria" as const, reason: "El cliente HTTP nuevo ya reemplazó este refactor.", evidence: "La rama refactor/http-client se fusionó hace una semana (PR #214).", nextStep: "Descartar la sesión.", days: 12 },
    { id: "s8", topicId: "tp-auth", runId: "run-demo-1", verdict: "olvidada" as const, reason: "Quedó una pista sin investigar en los reembolsos.", evidence: "Hay 3 commits sin PR en la rama fix/reembolsos y el último error sigue abierto.", nextStep: "Abrir el PR de fix/reembolsos y probar el caso de 0 centavos.", days: 6 },
    { id: "s6", topicId: "tp-calidad", runId: "run-demo-2", verdict: "vigente" as const, reason: "El experimento sigue activo en staging.", evidence: "La rama feature/flags tiene un PR abierto con cambios pedidos.", nextStep: "Responder los comentarios del PR.", days: 4 },
  ];
  analyses.forEach((a) =>
    store.put("sessionAnalysis", {
      id: a.id, spaceId: work.id, topicId: a.topicId, verdict: a.verdict, reason: a.reason, evidence: a.evidence, nextStep: a.nextStep,
      sessionUpdatedAt: ago(now, a.days * 1440), analyzedAt: ago(now, 100), runId: a.runId, dismissed: false,
    }),
  );

  const base = { spaceId: work.id, state: "open" as const, snoozedUntil: null, monitorId: null, verdict: null, draft: null, agentRun: null, url: null };
  const items: Item[] = [
    {
      ...base, id: "i-ana", origin: "direct", source: "Slack · DM",
      title: "Ana necesita la fecha de entrega del módulo de pagos",
      excerpt: "¿Me confirmas una fecha? Así le respondo al cliente antes del almuerzo.",
      waitingSince: ago(now, 120), asksSomething: true,
      draft: "¡Hola Ana! Queda listo el jueves en la mañana: el PR ya pasó los checks y solo falta una review. Te aviso apenas esté en staging.",
      agentRun: { adapter: "t3", sessionId: "s4", projectName: "pagos-api", status: "done", startedAt: ago(now, 50), url: "https://app.t3.codes/",
        reply: "El flujo de pagos está completo en feat/pagos. El PR pasó los checks y solo falta una review. Si se aprueba mañana, puede estar en staging el jueves." },
    },
    {
      ...base, id: "i-t3-oauth", origin: "agent", source: "T3 · pagos-api",
      title: "Migrar auth a OAuth", excerpt: "La sesión te pregunta: ¿uso refresh tokens rotativos o fijos?",
      waitingSince: ago(now, 8), asksSomething: false,
      agentRun: { adapter: "t3", sessionId: "s1", projectName: "pagos-api", status: "waiting", reply: null, startedAt: ago(now, 30), url: "https://app.t3.codes/" },
    },
    {
      ...base, id: "i-cobro", origin: "monitor", monitorId: "mon-pagos", verdict: "work", source: "Slack · #soporte-pagos",
      title: "Cliente reporta un cobro duplicado", excerpt: "Un cliente dice que le cobramos dos veces la suscripción de noviembre.",
      waitingSince: ago(now, 12), asksSomething: false,
    },
    {
      ...base, id: "i-legal", origin: "direct", source: "Correo",
      title: "Legal pide firmar el anexo del contrato antes del viernes", excerpt: "Adjuntamos el anexo para tu firma.",
      waitingSince: ago(now, 300), asksSomething: true,
    },
    {
      ...base, id: "i-cupones", origin: "direct", source: "Slack · #producto",
      title: "Marcos pregunta si los cupones llegan para el 3", excerpt: "¿El endpoint de cupones llega para el 3?",
      waitingSince: ago(now, 180), asksSomething: true,
      agentRun: { adapter: "t3", sessionId: "s3", projectName: "pagos-api", status: "working", reply: null, startedAt: ago(now, 2), url: "https://app.t3.codes/" },
    },
    {
      ...base, id: "i-safari", origin: "monitor", monitorId: "mon-pagos", verdict: "doubt", source: "Discord · #reportes-de-bugs",
      title: "Botón de pagar deshabilitado en Safari", excerpt: "El botón de pagar se ve deshabilitado en Safari. ¿Les pasa a otros?",
      waitingSince: ago(now, 120), asksSomething: false,
    },
    {
      ...base, id: "i-latencia", origin: "monitor", monitorId: "mon-pagos", verdict: "info", source: "Slack · #pagos-alertas",
      title: "Latencia de cobros normalizada", excerpt: "p95 320 ms", waitingSince: ago(now, 180), asksSomething: false,
    },
    {
      ...base, spaceId: "personal", id: "i-personal", origin: "direct", source: "Correo",
      title: "Confirmar la reserva del sábado", excerpt: "¿Nos confirmas la hora?", waitingSince: ago(now, 60), asksSomething: true,
    },
    {
      ...base, id: "i-snz-work", origin: "direct", source: "Slack · #producto", state: "snoozed", snoozedUntil: new Date(now.getTime() + 20 * 3600_000).toISOString(),
      title: "Revisar el roadmap del trimestre", excerpt: "¿Puedes darle una mirada antes del lunes?", waitingSince: ago(now, 400), asksSomething: true,
    },
    {
      ...base, id: "i-done-work", origin: "direct", source: "Correo", state: "done", closedAt: ago(now, 90), repliedAt: ago(now, 90),
      title: "Factura de noviembre aprobada", excerpt: "Gracias por aprobar la factura.", waitingSince: ago(now, 500), asksSomething: false,
    },
    {
      ...base, spaceId: "personal", id: "i-snz-personal", origin: "direct", source: "Correo", state: "snoozed", snoozedUntil: new Date(now.getTime() + 48 * 3600_000).toISOString(),
      title: "Renovar el seguro del auto", excerpt: "Vence a fin de mes.", waitingSince: ago(now, 700), asksSomething: false,
    },
    {
      ...base, spaceId: "personal", id: "i-done-personal", origin: "direct", source: "Correo", state: "done", closedAt: ago(now, 200),
      title: "Pagar la matrícula del gimnasio", excerpt: "Recordatorio de pago.", waitingSince: ago(now, 900), asksSomething: false,
    },
  ];
  const asked = (id: string, who: string, title: string, text: string, sentMin: number, status: "esperando" | "respondio" | "vencido", extra: Partial<Item> = {}): Item => ({
    ...base, id, origin: "outgoing", state: status === "esperando" ? "waiting" : "open", source: "Slack · DM", title, excerpt: text,
    waitingSince: ago(now, sentMin), asksSomething: false,
    message: { id: `acc-slack:D${id}:1`, accountId: slack.id, placeId: null, author: "Yo", text, at: ago(now, sentMin), url: "", threadKey: `D${id}:1`, where: "DM" },
    followUp: { kind: "dm", who, sentText: text, sentAt: ago(now, sentMin), dueAt: ago(now, status === "vencido" ? 60 : -600), status },
    ...extra,
  });
  items.push(
    asked("i-out-pr", "Lucas", "Revisar el PR de SISE", "Lucas, ¿puedes revisar el PR de SISE hoy?", 180, "esperando"),
    asked("i-out-fecha", "Ana", "Confirmar la fecha de la demo", "Ana, ¿me confirmas la fecha de la demo?", 400, "respondio", {
      waitingSince: ago(now, 15),
      followUp: {
        kind: "dm", who: "Ana", sentText: "Ana, ¿me confirmas la fecha de la demo?", sentAt: ago(now, 400), dueAt: ago(now, -600), status: "respondio",
        reply: { id: "acc-slack:Di-out-fecha:2", accountId: slack.id, placeId: null, author: "Ana", text: "Sí, es el jueves a las 10.", at: ago(now, 15), url: "", threadKey: "Di-out-fecha:2", where: "DM" },
      },
    }),
    asked("i-out-deploy", "Marcos", "Avisar cuando esté el deploy", "Marcos, ¿me avisas cuando esté el deploy en staging?", 3000, "vencido"),
  );
  items.push({
    ...base, id: "analysis-s8", origin: "agent", source: "T3 · análisis", title: "Sesión olvidada: Revisar logs de reembolsos",
    excerpt: "Quedó una pista sin investigar en los reembolsos. · Siguiente paso: Abrir el PR de fix/reembolsos y probar el caso de 0 centavos.",
    url: "https://app.t3.codes/", waitingSince: ago(now, 100), asksSomething: false, analysisOf: "s8",
  });
  items.forEach((i) => store.put("item", i));
  seedUsage(store, now, work.id);
  store.setSetting("activeSpace", work.id);
  store.setSetting("demo", "1");
}


/** Fake AI usage over the last 40 days (deterministic) so the "Uso" screen is not empty in demo mode. */
function seedUsage(store: Store, now: Date, spaceId: string) {
  const ops: { op: string; tier: "fast" | "smart"; cost: number; out: number; ms: number }[] = [
    { op: "classify", tier: "fast", cost: 0.004, out: 300, ms: 4000 },
    { op: "summarize", tier: "fast", cost: 0.003, out: 250, ms: 3500 },
    { op: "analyze", tier: "smart", cost: 0.06, out: 1500, ms: 25000 },
    { op: "draft", tier: "smart", cost: 0.03, out: 600, ms: 12000 },
    { op: "digest", tier: "fast", cost: 0.01, out: 700, ms: 9000 },
    { op: "cluster", tier: "smart", cost: 0.12, out: 2500, ms: 45000 },
    { op: "findSessions", tier: "fast", cost: 0.006, out: 200, ms: 5000 },
  ];
  for (let i = 0; i < 90; i++) {
    const o = ops[(i * 3 + (i >> 1)) % ops.length]!;
    const k = 0.6 + ((i * 37) % 80) / 100;
    const claude = i % 5 !== 4;
    const failed = i % 23 === 11;
    store.put("usageEvent", {
      id: `demo-usage-${i}`, spaceId, at: new Date(now.getTime() - (i * 0.44 * 86_400_000) - (i % 7) * 3_600_000).toISOString(), source: "cli", operation: o.op,
      provider: claude ? "claude" : "codex", account: claude ? "~/.claude-trabajo" : "~/.codex-personal", model: claude ? (o.tier === "fast" ? "claude-haiku-4-5" : "claude-sonnet-5-5") : null,
      effort: null, tier: o.tier, durationMs: Math.round(o.ms * k), inputTokens: claude ? Math.round(3000 * k) : null, outputTokens: claude ? Math.round(o.out * k) : null,
      cacheReadTokens: claude ? Math.round(9000 * k) : null, cacheWriteTokens: claude ? Math.round(1500 * k) : null, costUsd: claude && !failed ? +(o.cost * k).toFixed(4) : null,
      ok: !failed, error: failed ? "Claude Code devolvió un error" : null, threadId: null, url: null,
    });
  }
  for (let i = 0; i < 8; i++) {
    store.put("usageEvent", {
      id: `demo-usage-t3-${i}`, spaceId, at: new Date(now.getTime() - i * 3.3 * 86_400_000 - 3_600_000).toISOString(), source: "t3", operation: i % 3 === 2 ? "mergeContext" : "analysis",
      provider: "claudeAgent", account: "Claude (trabajo)", model: "claude-sonnet-5-5", effort: "high", tier: null, durationMs: 90_000 + i * 20_000, inputTokens: 40 + i, outputTokens: 4000 + i * 300,
      cacheReadTokens: 250_000 + i * 20_000, cacheWriteTokens: 30_000, costUsd: +(0.35 + i * 0.07).toFixed(3), ok: true, error: null, threadId: `mcp:demo-${i}`, url: "https://app.t3.codes/",
    });
  }
  store.put("usageEvent", {
    id: "demo-usage-session", spaceId, at: new Date(now.getTime() - 86_400_000).toISOString(), source: "t3", operation: "mergeSession", provider: "claudeAgent", account: "Claude (trabajo)",
    model: null, effort: null, tier: null, durationMs: null, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costUsd: 1.2, ok: true, error: null, threadId: "mcp:demo-s", url: null,
  });
}
