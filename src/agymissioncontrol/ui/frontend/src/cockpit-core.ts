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

export interface ChartXAxisTick {
  x: number;
  label: string;
  anchor: "start" | "middle" | "end";
}

export interface ChartData {
  series: ChartSeries[];
  xTicks: ChartXAxisTick[];
}

export interface CockpitSnapshot {
  pools: QuotaPoolStatus[];
  points: QuotaHistoryPoint[];
  sessions: SessionRecord[];
  locks: SharedLockRecord[];
  updated_at?: string;
}

export const REFRESH_INTERVAL_MS = 15000;

export const CHART_LEFT_PAD = 44;
export const CHART_RIGHT_PAD = 780;
export const CHART_TOP_PAD = 14;
export const CHART_BOTTOM_PAD = 182;
export const CHART_X_AXIS_LABEL_Y = 206;

const _CLAUDE_GPT_TOKENS = ["claude", "gpt", "sonnet", "opus", "haiku", "3p"];

export function modelFamilySortKey(modelFamily: string): [number, string] {
  const normalized = modelFamily.toLowerCase().trim();
  if (
    normalized === "claude and gpt models" ||
    _CLAUDE_GPT_TOKENS.some((token) => normalized.includes(token))
  ) {
    return [2, normalized];
  }
  if (normalized.includes("gemini")) {
    return [0, normalized];
  }
  return [1, normalized];
}

export function compareModelFamilies(a: string, b: string): number {
  const [tierA, nameA] = modelFamilySortKey(a);
  const [tierB, nameB] = modelFamilySortKey(b);
  if (tierA !== tierB) {
    return tierA - tierB;
  }
  return nameA.localeCompare(nameB);
}

const KNOWN_SERIES_COLORS: Record<string, { rolling: string; weekly: string }> = {
  "gemini models": { rolling: "#10b981", weekly: "#06b6d4" },
  "gemini 4 argon": { rolling: "#a855f7", weekly: "#ec4899" },
  "gemini 4 pro": { rolling: "#3b82f6", weekly: "#eab308" },
  "gemini 4 flash": { rolling: "#84cc16", weekly: "#14b8a6" },
  "claude and gpt models": { rolling: "#f59e0b", weekly: "#f43f5e" },
  "claude / gpt-oss": { rolling: "#f59e0b", weekly: "#f43f5e" },
};

export const FALLBACK_SERIES_COLORS = [
  "#10b981",
  "#f59e0b",
  "#a855f7",
  "#f43f5e",
  "#06b6d4",
  "#eab308",
  "#ec4899",
  "#84cc16",
];

export function resolveSeriesColor(
  modelFamily: string,
  limitType: string,
  fallbackIndex: number,
): string {
  const normalizedFamily = modelFamily.toLowerCase().trim();
  const isWeekly = limitType.toLowerCase().includes("week");
  const entry = KNOWN_SERIES_COLORS[normalizedFamily];
  if (entry) {
    return isWeekly ? entry.weekly : entry.rolling;
  }
  if (_CLAUDE_GPT_TOKENS.some((token) => normalizedFamily.includes(token))) {
    return isWeekly ? "#f43f5e" : "#f59e0b";
  }
  return FALLBACK_SERIES_COLORS[fallbackIndex % FALLBACK_SERIES_COLORS.length];
}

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

function formatAxisTimestamp(tsMs: number, spanMs: number): string {
  const date = new Date(tsMs);
  const oneDayMs = 24 * 60 * 60 * 1000;
  const sevenDaysMs = 7 * oneDayMs;
  if (spanMs < oneDayMs) {
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  if (spanMs <= sevenDaysMs) {
    return date.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
  });
}

function buildXAxisTicks(minTs: number, maxTs: number): ChartXAxisTick[] {
  const spanMs = Math.max(0, maxTs - minTs);
  if (minTs === maxTs) {
    return [
      {
        x: Number(((CHART_LEFT_PAD + CHART_RIGHT_PAD) / 2).toFixed(1)),
        label: formatAxisTimestamp(minTs, spanMs),
        anchor: "middle",
      },
    ];
  }

  const ticks: ChartXAxisTick[] = [];
  const stepCount = 4;
  for (let i = 0; i <= stepCount; i += 1) {
    const ratio = i / stepCount;
    const x = CHART_LEFT_PAD + ratio * (CHART_RIGHT_PAD - CHART_LEFT_PAD);
    const ts = Math.round(minTs + ratio * spanMs);
    const anchor: "start" | "middle" | "end" =
      i === 0 ? "start" : i === stepCount ? "end" : "middle";
    ticks.push({
      x: Number(x.toFixed(1)),
      label: formatAxisTimestamp(ts, spanMs),
      anchor,
    });
  }
  return ticks;
}

export function buildChartData(history: QuotaHistoryPoint[], selectedPoolFilter: string): ChartData {
  const filtered = history.filter(
    (pt) => selectedPoolFilter === "ALL" || pt.model_family === selectedPoolFilter,
  );
  if (filtered.length === 0) {
    return { series: [], xTicks: [] };
  }
  const parsed = filtered
    .map((pt) => ({ pt, ts: Date.parse(pt.timestamp) }))
    .filter((item) => !Number.isNaN(item.ts))
    .sort((a, b) => a.ts - b.ts);
  if (parsed.length === 0) {
    return { series: [], xTicks: [] };
  }

  const minTs = parsed[0].ts;
  const maxTs = parsed[parsed.length - 1].ts;
  const spanTs = Math.max(1, maxTs - minTs);

  const grouped = new Map<string, ChartDot[]>();
  for (const { pt, ts } of parsed) {
    const key = `${pt.model_family}::${pt.limit_type}`;
    const x =
      maxTs === minTs
        ? (CHART_LEFT_PAD + CHART_RIGHT_PAD) / 2
        : CHART_LEFT_PAD + ((ts - minTs) / spanTs) * (CHART_RIGHT_PAD - CHART_LEFT_PAD);
    const clampedPct = Math.max(0, Math.min(100, pt.remaining_pct));
    const y = CHART_BOTTOM_PAD - (clampedPct / 100) * (CHART_BOTTOM_PAD - CHART_TOP_PAD);
    const list = grouped.get(key) ?? [];
    list.push({
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(1)),
      title: `${pt.model_family} (${pt.limit_type}): ${clampedPct.toFixed(1)}% at ${pt.timestamp}`,
    });
    grouped.set(key, list);
  }

  const entries = Array.from(grouped.entries()).sort(([keyA], [keyB]) => {
    const [familyA, limitA] = keyA.split("::");
    const [familyB, limitB] = keyB.split("::");
    const familyCmp = compareModelFamilies(familyA, familyB);
    if (familyCmp !== 0) {
      return familyCmp;
    }
    const dashedA = limitA.toLowerCase().includes("week") ? 1 : 0;
    const dashedB = limitB.toLowerCase().includes("week") ? 1 : 0;
    if (dashedA !== dashedB) {
      return dashedA - dashedB;
    }
    return limitA.localeCompare(limitB);
  });

  const series: ChartSeries[] = entries.map(([key, dots], idx) => {
    const [modelFamily, limitType] = key.split("::");
    return {
      key,
      modelFamily,
      limitType,
      color: resolveSeriesColor(modelFamily, limitType, idx),
      dashed: limitType.toLowerCase().includes("week"),
      pointsAttr: dots.map((d) => `${d.x},${d.y}`).join(" "),
      dots,
    };
  });

  return {
    series,
    xTicks: buildXAxisTicks(minTs, maxTs),
  };
}

export function buildChartSeries(
  history: QuotaHistoryPoint[],
  selectedPoolFilter: string,
): ChartSeries[] {
  return buildChartData(history, selectedPoolFilter).series;
}

export function renderChartSvgMarkup(data: ChartData): string {
  const axisMarkup = data.xTicks
    .map(
      (tick) =>
        `<line x1="${tick.x}" y1="${CHART_TOP_PAD}" x2="${tick.x}" y2="${CHART_BOTTOM_PAD}" stroke="var(--border-subtle, #2d3139)" stroke-width="1" stroke-dasharray="2 3" />` +
        `<line x1="${tick.x}" y1="${CHART_BOTTOM_PAD}" x2="${tick.x}" y2="${CHART_BOTTOM_PAD + 6}" stroke="var(--text-muted, #64748b)" stroke-width="1" />` +
        `<text x="${tick.x}" y="${CHART_X_AXIS_LABEL_Y}" text-anchor="${tick.anchor}" fill="var(--text-muted, #64748b)" font-size="10" font-family="monospace">${escapeXml(tick.label)}</text>`,
    )
    .join("");

  const seriesMarkup = data.series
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

  return `${axisMarkup}${seriesMarkup}`;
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
    availableFamilies: Array.from(new Set(pools.map((p) => p.model_family))).sort(
      compareModelFamilies,
    ),
  };
}
