import { formatShortOrderNumber } from "@/lib/order-number-tokens";
import { skuCountFromSpecs } from "@/lib/skus";
import { partCardTitle } from "@/lib/group-orders";

export const ACTIVITY_TYPES = [
  "Design",
  "Revision",
  "Prepress",
  "Proof Review",
  "Client Communication",
  "Admin",
  "Meeting",
  "Other",
] as const;

export type ActivityType = (typeof ACTIVITY_TYPES)[number];
export type TimerKind = "designer" | "prepress";
export type TimeReportKind = "designer" | "prepress" | "production";

export function timerKindFromActivity(
  activityType: string | null | undefined
): TimerKind {
  return activityType === "Prepress" ? "prepress" : "designer";
}

export function isActivityType(value: unknown): value is ActivityType {
  return (
    typeof value === "string" &&
    (ACTIVITY_TYPES as readonly string[]).includes(value)
  );
}

/** Why a designer paused — required at pause so break time can't read as work. */
export const PAUSE_REASONS = [
  { value: "jumped_job", label: "Jumped to another job" },
  { value: "break", label: "Break" },
  { value: "waiting", label: "Waiting on an answer" },
  { value: "rejection", label: "Customer rejection came in" },
  { value: "other", label: "Other" },
  { value: "quick_check", label: "Quick check on another job" },
] as const;

export type PauseReason = (typeof PAUSE_REASONS)[number]["value"];

export function isPauseReason(value: unknown): value is PauseReason {
  return (
    typeof value === "string" &&
    PAUSE_REASONS.some((r) => r.value === value)
  );
}

export function pauseReasonLabel(value: string | null | undefined): string {
  const v = (value ?? "").trim();
  return PAUSE_REASONS.find((r) => r.value === v)?.label ?? "";
}

export interface TimeEntry {
  id: string;
  tenant_id: string;
  user_id: string;
  order_id: string | null;
  order_title: string | null;
  custom_task_name: string | null;
  activity_type: ActivityType;
  /** Separate work clock; Prepress entries never share designer timer state. */
  timer_kind: TimerKind;
  started_at: string;
  ended_at: string | null;
  /** When set, the timer is paused (clock frozen). */
  paused_at: string | null;
  /** Accumulated seconds spent paused across prior pause intervals. */
  paused_seconds: number;
  /** Why the timer is currently paused (see PAUSE_REASONS); null when running. */
  pause_reason: string | null;
  notes: string | null;
  created_at: string;
  /** Computed server-side at query time */
  duration_seconds: number;
  /** Live order title when join succeeds; falls back to order_title snapshot */
  job_title?: string | null;
  job_number?: string | null;
  customer_name?: string | null;
  user_display_name?: string | null;
  /** SKU row count on the job (same as the board card). */
  sku_count?: number | null;
}

export interface TimeReportResponse {
  daily_totals: {
    date: string;
    seconds: number;
    /** Distinct jobs with time on this day. */
    job_count: number;
    /** Sum of SKU counts for those jobs (custom tasks count as 1). */
    sku_count: number;
    /** Clock time at the desk this day (overlapping jobs count once per person). */
    pc_seconds?: number;
  }[];
  per_job: {
    job_id: string | null;
    /** Short order # / custom task — used as fallback. */
    job_title: string;
    /** `3021-1 | SKU qty: 200 | Customer | Line item` */
    job_label: string;
    seconds: number;
    /** SKU row count on the job (same as the board card). Custom tasks count as 1. */
    sku_count?: number;
    /** People who logged timer time on this job (deduped, sorted). */
    designers?: string[];
  }[];
  per_activity: { activity_type: string; seconds: number }[];
  per_user?: { user_id: string; display_name: string; seconds: number }[];
  /**
   * Wall-clock time at the desk: overlapping timers for the same person count once.
   * Total hours (sum of daily_totals) still adds every job.
   */
  pc_seconds?: number;
  kind?: TimeReportKind;
  /** Board-move lag from leaving Prepress until entering a Production column. */
  prepress_to_production?: {
    count: number;
    avg_seconds: number;
    median_seconds: number;
    min_seconds: number;
    max_seconds: number;
    daily: { date: string; count: number; seconds: number }[];
  };
  /** Jobs dropped into production vs completed, and dwell while in production. */
  production_flow?: {
    entered_count: number;
    completed_count: number;
    avg_duration_seconds: number;
    median_duration_seconds: number;
    min_seconds: number;
    max_seconds: number;
    daily_entered: { date: string; count: number; seconds: number }[];
    daily_completed: { date: string; count: number; seconds: number }[];
  };
}

/** HH:MM:SS elapsed display */
export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Hours with one decimal, e.g. "2.5 hrs" */
export function formatHours(seconds: number): string {
  return `${(Math.max(0, seconds) / 3600).toFixed(1)} hrs`;
}

export function durationSeconds(
  startedAt: string,
  endedAt: string | null,
  nowMs: number = Date.now(),
  opts?: { pausedAt?: string | null; pausedSeconds?: number }
): number {
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) return 0;
  const pausedSec = Math.max(0, Math.floor(opts?.pausedSeconds ?? 0));
  let endMs: number;
  if (endedAt) {
    endMs = new Date(endedAt).getTime();
  } else if (opts?.pausedAt) {
    endMs = new Date(opts.pausedAt).getTime();
  } else {
    endMs = nowMs;
  }
  if (Number.isNaN(endMs)) return 0;
  return Math.max(0, Math.floor((endMs - start) / 1000) - pausedSec);
}

export function isTimerPaused(entry: {
  ended_at?: string | null;
  paused_at?: string | null;
}): boolean {
  return !entry.ended_at && Boolean(entry.paused_at);
}

export function entrySubjectLabel(entry: {
  custom_task_name?: string | null;
  job_title?: string | null;
  order_title?: string | null;
  job_number?: string | null;
}): string {
  const custom = entry.custom_task_name?.trim();
  if (custom) return custom;
  const live = entry.job_title?.trim();
  if (live) return live;
  const snap = entry.order_title?.trim();
  if (snap) return snap;
  return "Untitled job";
}

/** Local calendar date YYYY-MM-DD */
export function localDateString(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Start of local day as ISO string */
export function localDayStartIso(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}

/** End of local day (exclusive next midnight) as ISO string */
export function localDayEndExclusiveIso(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d + 1, 0, 0, 0, 0).toISOString();
}

export function startOfWeekMonday(d: Date = new Date()): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = copy.getDay(); // 0 Sun … 6 Sat
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

export function addDays(d: Date, n: number): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() + n);
  return copy;
}

/** Per-job report row: `3021-1 | SKU qty: 6 | Customer | Line item` (SKU count, same as the board card). */
export function formatTimeReportJobLabel(params: {
  customTaskName?: string | null;
  orderTitle: string;
  specs?: Record<string, unknown> | null;
  customerName?: string | null;
}): string {
  const custom = params.customTaskName?.trim();
  if (custom && !params.orderTitle) return custom;
  if (custom && !params.specs) return custom;

  const jobNo = formatShortOrderNumber(params.orderTitle) || params.orderTitle;
  const skuCount = skuCountFromSpecs(params.specs);
  const skuPart = skuCount > 0 ? `SKU qty: ${skuCount}` : null;
  const customer = params.customerName?.trim() || null;
  const item = partCardTitle({
    title: params.orderTitle,
    specs: params.specs ?? null,
  });
  const itemPart =
    item && item.trim() && item.trim() !== jobNo && item.trim() !== params.orderTitle
      ? item.trim()
      : null;

  return [jobNo, skuPart, customer, itemPart].filter(Boolean).join(" | ");
}

/** Fired in the browser when timers start/stop so the sidebar widget refreshes. */
export const TIME_ENTRIES_CHANGED_EVENT = "ppm:time-entries-changed";

export function notifyTimeEntriesChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(TIME_ENTRIES_CHANGED_EVENT));
}
