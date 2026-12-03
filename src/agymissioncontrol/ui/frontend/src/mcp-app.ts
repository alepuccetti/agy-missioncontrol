import {
  App,
  type McpUiHostContext,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import {
  CHART_BOTTOM_PAD,
  CHART_TOP_PAD,
  CHART_X_AXIS_LABEL_Y,
  type CockpitSnapshot,
  type QuotaHistoryPoint,
  type QuotaPoolStatus,
  REFRESH_INTERVAL_MS,
  type SessionRecord,
  type SharedLockRecord,
  buildChartData,
  compareModelFamilies,
  computeKpis,
  formatDuration,
  formatPct,
  meterFillClass,
  renderLucideIcons,
  secondsUntilIso,
  sessionRemainingLabel,
  unwrapArray,
} from "./cockpit-core";

const SVG_NS = "http://www.w3.org/2000/svg";

interface McpToolResultLike {
  isError?: boolean;
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

interface CockpitState {
  pools: QuotaPoolStatus[];
  history: QuotaHistoryPoint[];
  sessions: SessionRecord[];
  locks: SharedLockRecord[];
  selectedPoolFilter: string;
  autoRefresh: boolean;
  isRefreshing: boolean;
  busyKey: string;
  errorMessage: string;
  lastFetchedAt: string;
  nowMs: number;
  pollTimer: number | null;
  tickTimer: number | null;
}

const state: CockpitState = {
  pools: [],
  history: [],
  sessions: [],
  locks: [],
  selectedPoolFilter: "ALL",
  autoRefresh: true,
  isRefreshing: false,
  busyKey: "",
  errorMessage: "",
  lastFetchedAt: "Never",
  nowMs: Date.now(),
  pollTimer: null,
  tickTimer: null,
};

function requireElement<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return node as T;
}

function createIcon(name: string, extraClass = ""): HTMLElement {
  const icon = document.createElement("i");
  icon.setAttribute("data-lucide", name);
  icon.className = extraClass ? `icon ${extraClass}` : "icon";
  return icon;
}

function createTextSpan(text: string, className = ""): HTMLSpanElement {
  const span = document.createElement("span");
  if (className) {
    span.className = className;
  }
  span.textContent = text;
  return span;
}

function extractErrorText(result: McpToolResultLike): string {
  if (!Array.isArray(result.content)) {
    return "MCP tool call failed.";
  }
  const texts = result.content
    .map((block) => (typeof block?.text === "string" ? block.text : ""))
    .filter((text) => text.length > 0);
  return texts.length > 0 ? texts.join(" ") : "MCP tool call failed.";
}

function applyHostThemeContext(ctx: McpUiHostContext | undefined): void {
  if (!ctx) {
    return;
  }
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function applyToolResult(result: McpToolResultLike): void {
  if (result.isError) {
    state.errorMessage = extractErrorText(result);
    render();
    return;
  }

  const sc = result.structuredContent as Partial<CockpitSnapshot> | undefined;
  if (!sc || typeof sc !== "object") {
    return;
  }

  state.pools = unwrapArray<QuotaPoolStatus>(sc, "pools").sort((a, b) =>
    compareModelFamilies(a.model_family, b.model_family),
  );
  state.history = unwrapArray<QuotaHistoryPoint>(sc, "points");
  state.sessions = unwrapArray<SessionRecord>(sc, "sessions");
  state.locks = unwrapArray<SharedLockRecord>(sc, "locks").sort((a, b) =>
    compareModelFamilies(a.model, b.model),
  );
  state.lastFetchedAt = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  state.errorMessage = "";
  render();
}

function renderMeterBlock(
  label: string,
  pct: number | null | undefined,
  resetIso: string | null | undefined,
  locked: boolean,
): HTMLElement {
  const block = document.createElement("div");
  block.className = "meter-block";

  const meta = document.createElement("div");
  meta.className = "meter-meta";
  meta.appendChild(createTextSpan(label, "meter-label"));

  const valWrap = document.createElement("span");
  valWrap.className = "meter-value";
  valWrap.appendChild(createTextSpan(formatPct(pct)));
  if (resetIso) {
    const countdownSpan = createTextSpan(
      ` (${formatDuration(secondsUntilIso(resetIso, state.nowMs))})`,
      "meta-path",
    );
    countdownSpan.dataset.countdownIso = resetIso;
    countdownSpan.dataset.countdownParens = "1";
    valWrap.appendChild(countdownSpan);
  }
  meta.appendChild(valWrap);

  const track = document.createElement("div");
  track.className = "meter-track";
  const fill = document.createElement("div");
  fill.className = `meter-fill ${meterFillClass(pct, locked)}`;
  const clamped = Math.max(0, Math.min(100, pct ?? 0));
  fill.style.inlineSize = `${clamped}%`;
  track.appendChild(fill);

  block.append(meta, track);
  return block;
}

function renderPools(): void {
  const emptyEl = requireElement<HTMLElement>("pools-empty");
  const listEl = requireElement<HTMLElement>("pools-list");
  listEl.replaceChildren();

  if (state.pools.length === 0) {
    emptyEl.hidden = false;
    listEl.hidden = true;
    return;
  }

  emptyEl.hidden = true;
  listEl.hidden = false;

  for (const pool of state.pools) {
    const card = document.createElement("article");
    card.className = pool.locked ? "card card-locked" : "card";

    const head = document.createElement("div");
    head.className = "card-head";
    const title = document.createElement("h3");
    title.className = "card-title";
    title.textContent = pool.model_family;
    const badge = createTextSpan(
      pool.locked ? "LOCKED" : "HEALTHY",
      pool.locked ? "badge badge-locked" : "badge badge-active",
    );
    head.append(title, badge);

    card.append(
      head,
      renderMeterBlock("5h Rolling", pool.rolling_pct, pool.rolling_reset_at, pool.locked),
      renderMeterBlock("Weekly Allowance", pool.weekly_pct, pool.weekly_reset_at, pool.locked),
    );
    listEl.appendChild(card);
  }
}

function renderChart(): void {
  const selectEl = requireElement<HTMLSelectElement>("pool-filter");
  const families = Array.from(
    new Set([
      ...state.pools.map((p) => p.model_family),
      ...state.history.map((h) => h.model_family),
    ]),
  ).sort(compareModelFamilies);

  if (state.selectedPoolFilter !== "ALL" && !families.includes(state.selectedPoolFilter)) {
    state.selectedPoolFilter = "ALL";
  }

  selectEl.replaceChildren();
  const allOpt = document.createElement("option");
  allOpt.value = "ALL";
  allOpt.textContent = "All Model Pools";
  selectEl.appendChild(allOpt);
  for (const family of families) {
    const opt = document.createElement("option");
    opt.value = family;
    opt.textContent = family;
    selectEl.appendChild(opt);
  }
  selectEl.value = state.selectedPoolFilter;

  const chartData = buildChartData(state.history, state.selectedPoolFilter);
  const emptyEl = requireElement<HTMLElement>("chart-empty");
  const containerEl = requireElement<HTMLElement>("chart-container");
  const layerEl = document.getElementById("chart-series-layer");
  const legendEl = requireElement<HTMLElement>("chart-legend");

  if (!layerEl) {
    return;
  }

  layerEl.replaceChildren();
  legendEl.replaceChildren();

  if (chartData.series.length === 0) {
    emptyEl.hidden = false;
    containerEl.hidden = true;
    return;
  }

  emptyEl.hidden = true;
  containerEl.hidden = false;

  for (const tick of chartData.xTicks) {
    const gridLine = document.createElementNS(SVG_NS, "line");
    gridLine.setAttribute("x1", String(tick.x));
    gridLine.setAttribute("y1", String(CHART_TOP_PAD));
    gridLine.setAttribute("x2", String(tick.x));
    gridLine.setAttribute("y2", String(CHART_BOTTOM_PAD));
    gridLine.setAttribute("stroke", "var(--border-subtle, #2d3139)");
    gridLine.setAttribute("stroke-width", "1");
    gridLine.setAttribute("stroke-dasharray", "2 3");

    const tickMark = document.createElementNS(SVG_NS, "line");
    tickMark.setAttribute("x1", String(tick.x));
    tickMark.setAttribute("y1", String(CHART_BOTTOM_PAD));
    tickMark.setAttribute("x2", String(tick.x));
    tickMark.setAttribute("y2", String(CHART_BOTTOM_PAD + 6));
    tickMark.setAttribute("stroke", "var(--text-muted, #64748b)");
    tickMark.setAttribute("stroke-width", "1");

    const labelEl = document.createElementNS(SVG_NS, "text");
    labelEl.setAttribute("x", String(tick.x));
    labelEl.setAttribute("y", String(CHART_X_AXIS_LABEL_Y));
    labelEl.setAttribute("text-anchor", tick.anchor);
    labelEl.setAttribute("fill", "var(--text-muted, #64748b)");
    labelEl.setAttribute("font-size", "10");
    labelEl.setAttribute("font-family", "monospace");
    labelEl.textContent = tick.label;

    layerEl.append(gridLine, tickMark, labelEl);
  }

  for (const series of chartData.series) {
    const group = document.createElementNS(SVG_NS, "g");
    const polyline = document.createElementNS(SVG_NS, "polyline");
    polyline.setAttribute("fill", "none");
    polyline.setAttribute("stroke", series.color);
    polyline.setAttribute("stroke-width", "2.2");
    if (series.dashed) {
      polyline.setAttribute("stroke-dasharray", "5 3");
    }
    polyline.setAttribute("points", series.pointsAttr);
    group.appendChild(polyline);

    for (const dot of series.dots) {
      const circle = document.createElementNS(SVG_NS, "circle");
      circle.setAttribute("cx", String(dot.x));
      circle.setAttribute("cy", String(dot.y));
      circle.setAttribute("r", "3");
      circle.setAttribute("fill", series.color);
      const title = document.createElementNS(SVG_NS, "title");
      title.textContent = dot.title;
      circle.appendChild(title);
      group.appendChild(circle);
    }
    layerEl.appendChild(group);

    const legendItem = document.createElement("span");
    legendItem.className = "legend-item";
    const swatch = document.createElement("span");
    swatch.className = series.dashed ? "legend-swatch legend-swatch-dashed" : "legend-swatch";
    swatch.style.color = series.color;
    legendItem.append(swatch, createTextSpan(`${series.modelFamily} · ${series.limitType}`));
    legendEl.appendChild(legendItem);
  }
}

function renderSessions(
  onWakeSession: (pid: number) => Promise<void>,
  onStopSession: (pid: number) => Promise<void>,
): void {
  const badgeEl = requireElement<HTMLElement>("sessions-count-badge");
  const emptyEl = requireElement<HTMLElement>("sessions-empty");
  const listEl = requireElement<HTMLElement>("sessions-list");
  badgeEl.textContent = `${state.sessions.length} registered`;
  listEl.replaceChildren();

  if (state.sessions.length === 0) {
    emptyEl.hidden = false;
    listEl.hidden = true;
    return;
  }

  emptyEl.hidden = true;
  listEl.hidden = false;

  for (const session of state.sessions) {
    const card = document.createElement("article");
    card.className = session.state === "SLEEPING" ? "card card-sleeping" : "card card-active";

    const head = document.createElement("div");
    head.className = "card-head";
    const titleWrap = document.createElement("div");
    const title = document.createElement("h3");
    title.className = "card-title";
    title.textContent = session.project_name;
    const pathEl = document.createElement("div");
    pathEl.className = "meta-path";
    pathEl.textContent = session.project_dir;
    titleWrap.append(title, pathEl);

    const stateBadge = createTextSpan(
      session.state,
      session.state === "SLEEPING" ? "badge badge-sleeping" : "badge badge-active",
    );
    head.append(titleWrap, stateBadge);

    const tagsRow = document.createElement("div");
    tagsRow.className = "meta-row";
    if (session.label) {
      tagsRow.appendChild(createTextSpan(session.label, "badge badge-indigo"));
    }
    tagsRow.appendChild(
      createTextSpan(`${session.model} · ${session.quota_group}`, "badge badge-info"),
    );

    const statsRow = document.createElement("div");
    statsRow.className = "meta-row";

    const pidWrap = document.createElement("span");
    pidWrap.append("PID ");
    const pidStrong = document.createElement("strong");
    pidStrong.textContent = String(session.pid);
    pidWrap.appendChild(pidStrong);

    const wakeWrap = document.createElement("span");
    wakeWrap.append("Wake: ");
    const wakeStrong = document.createElement("strong");
    wakeStrong.textContent = sessionRemainingLabel(session, state.nowMs);
    if (session.state === "SLEEPING" && session.wakes_at) {
      wakeStrong.dataset.countdownIso = session.wakes_at;
    }
    wakeWrap.appendChild(wakeStrong);

    const burnWrap = document.createElement("span");
    burnWrap.append("Burn: ");
    const burnStrong = document.createElement("strong");
    burnStrong.textContent = `$${(session.credit_burn_usd || 0).toFixed(2)}`;
    burnWrap.appendChild(burnStrong);

    statsRow.append(pidWrap, wakeWrap, burnWrap);

    const actions = document.createElement("div");
    actions.className = "card-actions";
    if (session.state === "SLEEPING") {
      const wakeBtn = document.createElement("button");
      wakeBtn.type = "button";
      wakeBtn.className = "btn btn-wake";
      wakeBtn.disabled = state.busyKey === `wake-${session.pid}`;
      wakeBtn.append(createIcon("play"), createTextSpan("Wake Early"));
      wakeBtn.addEventListener("click", () => {
        void onWakeSession(session.pid);
      });
      actions.appendChild(wakeBtn);
    }

    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "btn btn-danger";
    stopBtn.disabled = state.busyKey === `stop-${session.pid}`;
    stopBtn.append(createIcon("square"), createTextSpan("Stop Gate"));
    stopBtn.addEventListener("click", () => {
      void onStopSession(session.pid);
    });
    actions.appendChild(stopBtn);

    card.append(head, tagsRow, statsRow, actions);
    listEl.appendChild(card);
  }
}

function renderLocks(onClearLock: (model: string) => Promise<void>): void {
  const badgeEl = requireElement<HTMLElement>("locks-count-badge");
  const emptyEl = requireElement<HTMLElement>("locks-empty");
  const listEl = requireElement<HTMLElement>("locks-list");
  listEl.replaceChildren();

  if (state.locks.length === 0) {
    badgeEl.hidden = true;
    emptyEl.hidden = false;
    listEl.hidden = true;
    return;
  }

  badgeEl.hidden = false;
  badgeEl.textContent = `${state.locks.length} active`;
  emptyEl.hidden = true;
  listEl.hidden = false;

  for (const lock of state.locks) {
    const card = document.createElement("article");
    card.className = "card card-locked";

    const head = document.createElement("div");
    head.className = "card-head";
    const title = document.createElement("h3");
    title.className = "card-title";
    title.textContent = lock.model;
    const countdown = createTextSpan(
      formatDuration(secondsUntilIso(lock.locked_until, state.nowMs)),
      "badge badge-locked",
    );
    countdown.dataset.countdownIso = lock.locked_until;
    head.append(title, countdown);

    const metaRow = document.createElement("div");
    metaRow.className = "meta-row";
    const ownerWrap = document.createElement("span");
    ownerWrap.append("Owner PID: ");
    const ownerStrong = document.createElement("strong");
    ownerStrong.textContent = String(lock.locked_by_pid ?? "n/a");
    ownerWrap.appendChild(ownerStrong);
    metaRow.append(ownerWrap, createTextSpan(lock.reason || "Shared exhaustion lockout"));

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "btn btn-danger";
    clearBtn.disabled = state.busyKey === `lock-${lock.model}`;
    clearBtn.append(createIcon("unlock"), createTextSpan("Clear Lock"));
    clearBtn.addEventListener("click", () => {
      void onClearLock(lock.model);
    });
    actions.appendChild(clearBtn);

    card.append(head, metaRow, actions);
    listEl.appendChild(card);
  }
}

function updateLiveCountdowns(): void {
  state.nowMs = Date.now();
  const countdownNodes = document.querySelectorAll<HTMLElement>("[data-countdown-iso]");
  for (const node of countdownNodes) {
    const iso = node.dataset.countdownIso;
    if (!iso) {
      continue;
    }
    const label = formatDuration(secondsUntilIso(iso, state.nowMs));
    node.textContent = node.dataset.countdownParens === "1" ? ` (${label})` : label;
  }
}

let actionHandlers = {
  wakeSession: async (_pid: number): Promise<void> => {},
  stopSession: async (_pid: number): Promise<void> => {},
  clearLock: async (_model: string): Promise<void> => {},
};

function render(): void {
  const kpis = computeKpis(state.pools, state.sessions, state.locks);

  requireElement<HTMLElement>("last-fetched-at").textContent = state.lastFetchedAt;
  requireElement<HTMLElement>("kpi-active-gates").textContent = String(kpis.activeGateCount);
  requireElement<HTMLElement>("kpi-sleeping-gates").textContent = String(kpis.sleepingGateCount);
  requireElement<HTMLElement>("kpi-lowest-rolling").textContent = kpis.lowestRollingPct;
  requireElement<HTMLElement>("kpi-lowest-weekly").textContent = kpis.lowestWeeklyPct;
  requireElement<HTMLElement>("kpi-lock-count").textContent = String(kpis.lockCount);
  requireElement<HTMLElement>("kpi-total-burn").textContent = kpis.totalCreditBurn;

  const autoBtn = requireElement<HTMLButtonElement>("btn-auto-refresh");
  autoBtn.classList.toggle("btn-toggle-on", state.autoRefresh);
  autoBtn.setAttribute("aria-pressed", String(state.autoRefresh));
  requireElement<HTMLElement>("auto-refresh-label").textContent = state.autoRefresh
    ? "Auto-Refresh (15s): ON"
    : "Auto-Refresh (15s): OFF";

  const refreshBtn = requireElement<HTMLButtonElement>("btn-refresh-now");
  refreshBtn.disabled = state.isRefreshing;
  const refreshIcon = document.getElementById("refresh-icon");
  if (refreshIcon) {
    refreshIcon.classList.toggle("spinning", state.isRefreshing);
  }

  const wakeAllBtn = requireElement<HTMLButtonElement>("btn-wake-all");
  wakeAllBtn.disabled = kpis.sleepingGateCount === 0 || state.busyKey === "wake-all";

  const stopAllBtn = requireElement<HTMLButtonElement>("btn-stop-all");
  stopAllBtn.disabled = state.sessions.length === 0 || state.busyKey === "stop-all";

  const errorBanner = requireElement<HTMLElement>("error-banner");
  errorBanner.hidden = state.errorMessage.length === 0;
  requireElement<HTMLElement>("error-message").textContent = state.errorMessage;

  renderPools();
  renderChart();
  renderSessions(actionHandlers.wakeSession, actionHandlers.stopSession);
  renderLocks(actionHandlers.clearLock);
  queueMicrotask(renderLucideIcons);
}

async function main(): Promise<void> {
  const app = new App({ name: "Mission Control", version: "0.3.0" }, {});

  const callServerSnapshot = async (): Promise<void> => {
    if (state.isRefreshing) {
      return;
    }
    state.isRefreshing = true;
    render();
    try {
      const result = (await app.callServerTool({
        name: "get_cockpit_snapshot",
        arguments: { history_limit: 240 },
      })) as McpToolResultLike;
      applyToolResult(result);
    } catch (err) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
      render();
    } finally {
      state.isRefreshing = false;
      render();
    }
  };

  const runServerAction = async (
    name: "wake_gate_session" | "stop_gate_session" | "clear_model_lock",
    args: Record<string, unknown>,
    busyKey: string,
  ): Promise<void> => {
    state.busyKey = busyKey;
    state.errorMessage = "";
    render();
    try {
      const result = (await app.callServerTool({
        name,
        arguments: args,
      })) as McpToolResultLike;
      applyToolResult(result);
    } catch (err) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      state.busyKey = "";
      render();
    }
  };

  actionHandlers = {
    wakeSession: (pid: number) => runServerAction("wake_gate_session", { pid }, `wake-${pid}`),
    stopSession: (pid: number) => runServerAction("stop_gate_session", { pid }, `stop-${pid}`),
    clearLock: (model: string) => runServerAction("clear_model_lock", { model }, `lock-${model}`),
  };

  const startPolling = (): void => {
    if (state.pollTimer !== null) {
      window.clearInterval(state.pollTimer);
    }
    state.pollTimer = window.setInterval(() => {
      void callServerSnapshot();
    }, REFRESH_INTERVAL_MS);
  };

  const stopPolling = (): void => {
    if (state.pollTimer !== null) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  };

  requireElement<HTMLButtonElement>("btn-refresh-now").addEventListener("click", () => {
    void callServerSnapshot();
  });
  requireElement<HTMLButtonElement>("btn-auto-refresh").addEventListener("click", () => {
    state.autoRefresh = !state.autoRefresh;
    if (state.autoRefresh) {
      startPolling();
      void callServerSnapshot();
    } else {
      stopPolling();
      render();
    }
  });
  requireElement<HTMLButtonElement>("btn-wake-all").addEventListener("click", () => {
    void runServerAction("wake_gate_session", { all: true }, "wake-all");
  });
  requireElement<HTMLButtonElement>("btn-stop-all").addEventListener("click", () => {
    void runServerAction("stop_gate_session", { all: true }, "stop-all");
  });
  requireElement<HTMLButtonElement>("btn-dismiss-error").addEventListener("click", () => {
    state.errorMessage = "";
    render();
  });
  requireElement<HTMLSelectElement>("pool-filter").addEventListener("change", (event) => {
    state.selectedPoolFilter = (event.target as HTMLSelectElement).value;
    render();
  });

  // Register MCP Apps lifecycle handlers BEFORE calling connect() so no host notification is missed.
  app.ontoolinput = () => {
    state.isRefreshing = true;
    render();
  };
  app.ontoolresult = (result) => {
    state.isRefreshing = false;
    applyToolResult(result as McpToolResultLike);
  };
  app.ontoolcancelled = () => {
    state.isRefreshing = false;
    render();
  };
  app.onhostcontextchanged = (ctx) => {
    applyHostThemeContext(ctx);
  };

  render();

  try {
    await app.connect();
    applyHostThemeContext(app.getHostContext());
  } catch (err) {
    state.errorMessage = `Host bridge connection failed: ${err instanceof Error ? err.message : String(err)}`;
    render();
    return;
  }

  state.tickTimer = window.setInterval(updateLiveCountdowns, 1000);
  if (state.autoRefresh) {
    startPolling();
  }
  await callServerSnapshot();
}

void main();
