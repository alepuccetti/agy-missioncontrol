import Alpine from "alpinejs";
import {
  type ChartData,
  type ChartSeries,
  type QuotaHistoryPoint,
  type QuotaPoolStatus,
  REFRESH_INTERVAL_MS,
  type SessionRecord,
  type SharedLockRecord,
  buildChartData,
  compareModelFamilies,
  formatDuration,
  formatPct,
  meterFillClass,
  renderChartSvgMarkup,
  renderLucideIcons,
  secondsUntilIso,
  sessionRemainingLabel,
  unwrapArray,
} from "./cockpit-core";

export { REFRESH_INTERVAL_MS };
export type {
  ChartData,
  ChartSeries,
  QuotaHistoryPoint,
  QuotaPoolStatus,
  SessionRecord,
  SharedLockRecord,
};

const AUTO_REFRESH_STORAGE_KEY = "agymissioncontrol_auto_refresh";

function readAutoRefreshPreference(): boolean {
  try {
    const saved = window.localStorage.getItem(AUTO_REFRESH_STORAGE_KEY);
    return !(saved === "false" || saved === "0");
  } catch {
    return true;
  }
}

function saveAutoRefreshPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_REFRESH_STORAGE_KEY, String(enabled));
  } catch {
    // Storage may be unavailable under restrictive privacy modes.
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`${response.status} ${response.statusText}: ${text}`.trim());
  }
  return (await response.json()) as T;
}

declare global {
  interface Window {
    Alpine: typeof Alpine;
  }
}

function quotaCockpit() {
  return {
    pools: [] as QuotaPoolStatus[],
    history: [] as QuotaHistoryPoint[],
    sessions: [] as SessionRecord[],
    locks: [] as SharedLockRecord[],
    selectedPoolFilter: "ALL",
    autoRefresh: true,
    isRefreshing: false,
    busyKey: "" as string,
    errorMessage: "",
    lastFetchedAt: "Never",
    nowMs: Date.now(),
    pollTimer: null as number | null,
    tickTimer: null as number | null,

    init() {
      this.autoRefresh = readAutoRefreshPreference();
      this.tickTimer = window.setInterval(() => {
        this.nowMs = Date.now();
      }, 1000);
      if (this.autoRefresh) {
        this.startPolling();
      }
      void this.refreshAll();
    },

    destroy() {
      this.stopPolling();
      if (this.tickTimer !== null) {
        window.clearInterval(this.tickTimer);
        this.tickTimer = null;
      }
    },

    startPolling() {
      this.stopPolling();
      this.pollTimer = window.setInterval(() => {
        void this.refreshAll();
      }, REFRESH_INTERVAL_MS);
    },

    stopPolling() {
      if (this.pollTimer !== null) {
        window.clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    },

    toggleAutoRefresh() {
      this.autoRefresh = !this.autoRefresh;
      saveAutoRefreshPreference(this.autoRefresh);
      if (this.autoRefresh) {
        this.startPolling();
        void this.refreshAll();
      } else {
        this.stopPolling();
      }
    },

    async refreshAll() {
      if (this.isRefreshing) {
        return;
      }
      this.isRefreshing = true;
      this.errorMessage = "";
      try {
        const [poolsRes, historyRes, sessionsRes, locksRes] = await Promise.all([
          fetchJson<unknown>("/api/quota/status"),
          fetchJson<unknown>("/api/quota/history?limit=240"),
          fetchJson<unknown>("/api/sessions"),
          fetchJson<unknown>("/api/locks"),
        ]);
        this.pools = unwrapArray<QuotaPoolStatus>(poolsRes, "pools").sort((a, b) =>
          compareModelFamilies(a.model_family, b.model_family),
        );
        this.history = unwrapArray<QuotaHistoryPoint>(historyRes, "points");
        this.sessions = unwrapArray<SessionRecord>(sessionsRes, "sessions");
        this.locks = unwrapArray<SharedLockRecord>(locksRes, "locks").sort((a, b) =>
          compareModelFamilies(a.model, b.model),
        );
        this.lastFetchedAt = new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
      } catch (err) {
        this.errorMessage = err instanceof Error ? err.message : String(err);
      } finally {
        this.isRefreshing = false;
        queueMicrotask(renderLucideIcons);
      }
    },

    async postAction(url: string, busyKey: string) {
      this.busyKey = busyKey;
      this.errorMessage = "";
      try {
        await fetchJson<unknown>(url, { method: "POST" });
        await this.refreshAll();
      } catch (err) {
        this.errorMessage = err instanceof Error ? err.message : String(err);
      } finally {
        this.busyKey = "";
        queueMicrotask(renderLucideIcons);
      }
    },

    wakeSession(pid: number) {
      return this.postAction(`/api/wake/${pid}`, `wake-${pid}`);
    },

    stopSession(pid: number) {
      return this.postAction(`/api/stop/${pid}`, `stop-${pid}`);
    },

    wakeAll() {
      return this.postAction("/api/wake-all", "wake-all");
    },

    stopAll() {
      return this.postAction("/api/stop-all", "stop-all");
    },

    clearLock(model: string) {
      return this.postAction(`/api/locks/clear/${encodeURIComponent(model)}`, `lock-${model}`);
    },

    get activeGateCount(): number {
      return this.sessions.filter((s) => s.state === "ACTIVE").length;
    },

    get sleepingGateCount(): number {
      return this.sessions.filter((s) => s.state === "SLEEPING").length;
    },

    get lowestRollingPct(): string {
      const vals = this.pools
        .map((p) => p.rolling_pct)
        .filter((v): v is number => typeof v === "number" && !Number.isNaN(v));
      if (vals.length === 0) {
        return "n/a";
      }
      return `${Math.min(...vals).toFixed(1)}%`;
    },

    get lowestWeeklyPct(): string {
      const vals = this.pools
        .map((p) => p.weekly_pct)
        .filter((v): v is number => typeof v === "number" && !Number.isNaN(v));
      if (vals.length === 0) {
        return "n/a";
      }
      return `${Math.min(...vals).toFixed(1)}%`;
    },

    get totalCreditBurn(): string {
      const total = this.sessions.reduce((acc, s) => acc + (s.credit_burn_usd || 0), 0);
      return `$${total.toFixed(2)}`;
    },

    get availableFamilies(): string[] {
      const set = new Set<string>();
      for (const p of this.pools) {
        set.add(p.model_family);
      }
      for (const h of this.history) {
        set.add(h.model_family);
      }
      return Array.from(set).sort(compareModelFamilies);
    },

    get chartData(): ChartData {
      return buildChartData(this.history, this.selectedPoolFilter);
    },

    get chartSeries(): ChartSeries[] {
      return this.chartData.series;
    },

    get chartSvgMarkup(): string {
      return renderChartSvgMarkup(this.chartData);
    },

    meterFillClass(pct: number | null | undefined, locked: boolean): string {
      return meterFillClass(pct, locked);
    },

    formatPct(pct: number | null | undefined): string {
      return formatPct(pct);
    },

    countdownFromIso(iso: string | null | undefined): string {
      return formatDuration(secondsUntilIso(iso, this.nowMs));
    },

    sessionRemainingLabel(session: SessionRecord): string {
      return sessionRemainingLabel(session, this.nowMs);
    },
  };
}

window.Alpine = Alpine;
Alpine.data("quotaCockpit", quotaCockpit);
Alpine.start();
queueMicrotask(renderLucideIcons);
