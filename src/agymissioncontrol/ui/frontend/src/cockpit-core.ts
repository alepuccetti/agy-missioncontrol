import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  DollarSign,
  Layers,
  Lock,
  PauseCircle,
  Play,
  Radio,
  RefreshCw,
  ShieldAlert,
  Square,
  TrendingDown,
  Unlock,
  createIcons,
} from "lucide";

export interface SessionRecord {
  pid: number;
  project_name: string;
  project_dir: string;
  label: string;
  model: string;
  quota_group: string;
  state: "ACTIVE" | "SLEEPING" | "COMPLETED" | "STALE";
  wakes_at?: string | null;
  remaining_sleep_seconds?: number | null;
  credit_burn_usd: number;
  updated_at: string;
}

export interface QuotaPoolStatus {
  model_family: string;
  rolling_pct?: number | null;
  rolling_reset_at?: string | null;
  weekly_pct?: number | null;
  weekly_reset_at?: string | null;
  locked: boolean;
}

export interface SharedLockRecord {
  model: string;
  locked_until: string;
  locked_by_pid: number | null;
  reason: string;
  updated_at: string;
  remaining_seconds?: number;
}

export interface QuotaHistoryPoint {
  timestamp: string;
  model_family: string;
  limit_type: string;
  remaining_pct: number;
  reset_at: string;
}

export interface ChartDot {
  x: number;
  y: number;
  title: string;
}

export interface ChartSeries {
  key: string;
  modelFamily: string;
  limitType: string;
  color: string;
  dashed: boolean;
  pointsAttr: string;
  dots: ChartDot[];
}

export interface CockpitSnapshot {
  pools: QuotaPoolStatus[];
  points: QuotaHistoryPoint[];
  sessions: SessionRecord[];
  locks: SharedLockRecord[];
  updated_at?: string;
}

export const REFRESH_INTERVAL_MS = 15000;

export const FAMILY_COLORS: Record<string, string> = {
  "Gemini 4 Pro": "#0ea5e9",
  "Gemini 4 Argon": "#6366f1",
  "Gemini 4 Flash": "#10b981",
  "Claude / GPT-OSS": "#f59e0b",
};

export const DASHBOARD_ICONS = {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  DollarSign,
  Layers,
  Lock,
  PauseCircle,
  Play,
  Radio,
  RefreshCw,
  ShieldAlert,
  Square,
  TrendingDown,
  Unlock,
};

export function renderLucideIcons(): void {
  createIcons({ icons: DASHBOARD_ICONS });
}

export function formatDuration(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || Number.isNaN(totalSeconds)) {
    return "n/a";
  }
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  }
  return `${seconds}s`;
}

export function secondsUntilIso(isoTimestamp: string | null | undefined, nowMs: number): number | null {
  if (!isoTimestamp) {
    return null;
  }
  const targetMs = Date.parse(isoTimestamp);
  if (Number.isNaN(targetMs)) {
    return null;
  }
  return Math.max(0, Math.floor((targetMs - nowMs) / 1000));
}

export function unwrapArray<T>(payload: unknown, key: string): T[] {
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === "object" && Array.isArray((payload as Record<string, unknown>)[key])) {
    return (payload as Record<string, T[]>)[key];
  }
  return [];
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildChartSeries(history: QuotaHistoryPoint[], selectedPoolFilter: string): ChartSeries[] {
  const filtered = history.filter(
    (pt) => selectedPoolFilter === "ALL" || pt.model_family === selectedPoolFilter,
  );
  if (filtered.length === 0) {
    return [];
  }
  const parsed = filtered
    .map((pt) => ({ pt, ts: Date.parse(pt.timestamp) }))
    .filter((item) => !Number.isNaN(item.ts))
    .sort((a, b) => a.ts - b.ts);
  if (parsed.length === 0) {
    return [];
  }

  const leftPad = 44;
  const rightPad = 780;
  const topPad = 14;
  const bottomPad = 182;
  const minTs = parsed[0].ts;
  const maxTs = parsed[parsed.length - 1].ts;
  const spanTs = Math.max(1, maxTs - minTs);

  const grouped = new Map<string, ChartDot[]>();
  for (const { pt, ts } of parsed) {
    const key = `${pt.model_family}::${pt.limit_type}`;
    const x =
      maxTs === minTs
        ? (leftPad + rightPad) / 2
        : leftPad + ((ts - minTs) / spanTs) * (rightPad - leftPad);
    const clampedPct = Math.max(0, Math.min(100, pt.remaining_pct));
    const y = bottomPad - (clampedPct / 100) * (bottomPad - topPad);
    const list = grouped.get(key) ?? [];
    list.push({
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(1)),
      title: `${pt.model_family} (${pt.limit_type}): ${clampedPct.toFixed(1)}% at ${pt.timestamp}`,
    });
    grouped.set(key, list);
  }

  const series: ChartSeries[] = [];
  for (const [key, dots] of grouped.entries()) {
    const [modelFamily, limitType] = key.split("::");
    series.push({
      key,
      modelFamily,
      limitType,
      color: FAMILY_COLORS[modelFamily] ?? "#38bdf8",
      dashed: limitType.toLowerCase().includes("week"),
      pointsAttr: dots.map((d) => `${d.x},${d.y}`).join(" "),
      dots,
    });
  }
  return series;
}

export function renderChartSvgMarkup(seriesList: ChartSeries[]): string {
  return seriesList
    .map((series) => {
      const dashAttr = series.dashed ? ' stroke-dasharray="5 3"' : "";
      const dotsMarkup = series.dots
        .map(
          (dot) =>
            `<circle cx="${dot.x}" cy="${dot.y}" r="3" fill="${escapeXml(series.color)}"><title>${escapeXml(dot.title)}</title></circle>`,
        )
        .join("");
      return `<g><polyline fill="none" stroke="${escapeXml(series.color)}" stroke-width="2.2"${dashAttr} points="${escapeXml(series.pointsAttr)}" />${dotsMarkup}</g>`;
    })
    .join("");
}

export function meterFillClass(pct: number | null | undefined, locked: boolean): string {
  if (locked || (pct !== null && pct !== undefined && pct <= 15)) {
    return "fill-depleted";
  }
  if (pct !== null && pct !== undefined && pct <= 45) {
    return "fill-warning";
  }
  return "fill-healthy";
}

export function formatPct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) {
    return "n/a";
  }
  return `${pct.toFixed(1)}%`;
}

export function sessionRemainingLabel(session: SessionRecord, nowMs: number): string {
  if (session.state !== "SLEEPING") {
    return "Running";
  }
  const dynamicSecs = secondsUntilIso(session.wakes_at, nowMs);
  if (dynamicSecs !== null) {
    return formatDuration(dynamicSecs);
  }
  return formatDuration(session.remaining_sleep_seconds);
}

export function computeKpis(
  pools: QuotaPoolStatus[],
  sessions: SessionRecord[],
  locks: SharedLockRecord[],
): {
  activeGateCount: number;
  sleepingGateCount: number;
  lowestRollingPct: string;
  lowestWeeklyPct: string;
  lockCount: number;
  totalCreditBurn: string;
  availableFamilies: string[];
} {
  const activeGateCount = sessions.filter((s) => s.state === "ACTIVE").length;
  const sleepingGateCount = sessions.filter((s) => s.state === "SLEEPING").length;

  const rollingVals = pools
    .map((p) => p.rolling_pct)
    .filter((v): v is number => typeof v === "number" && !Number.isNaN(v));
  const weeklyVals = pools
    .map((p) => p.weekly_pct)
    .filter((v): v is number => typeof v === "number" && !Number.isNaN(v));

  const totalBurn = sessions.reduce((acc, s) => acc + (s.credit_burn_usd || 0), 0);

  return {
    activeGateCount,
    sleepingGateCount,
    lowestRollingPct: rollingVals.length === 0 ? "n/a" : `${Math.min(...rollingVals).toFixed(1)}%`,
    lowestWeeklyPct: weeklyVals.length === 0 ? "n/a" : `${Math.min(...weeklyVals).toFixed(1)}%`,
    lockCount: locks.length,
    totalCreditBurn: `$${totalBurn.toFixed(2)}`,
    availableFamilies: Array.from(new Set(pools.map((p) => p.model_family))),
  };
}
