/**
 * Auto-stop for forgotten job timers (designer + Prepress).
 *
 * A timer left running overnight or over a weekend inflates job time. The cron
 * `GET /api/cron/timer-auto-stop` banks every open timer once it is past its
 * deadline plus a grace period, ending it AT the deadline (not at cron time):
 *
 *   - Started on an open day before closing → deadline = closing time that day
 *     (shop time, America/Los_Angeles). Designer: Mon–Sat 5:30pm.
 *     Prepress: Mon–Fri 4:00pm.
 *   - Started after closing or on a closed day → deadline = start + 3 hours
 *     (after-hours allowance).
 *   - Paused timers end at the pause moment when that is earlier.
 *
 * Pure (no `@/` imports) so it runs under `node --test`.
 */

export const SHOP_TIME_ZONE = "America/Los_Angeles";

export type AutoStopKind = "designer" | "prepress";

type CloseCalendar = {
  /** Open weekdays, 0=Sun … 6=Sat. */
  days: number[];
  /** Closing time, decimal hours (17.5 = 5:30pm). */
  close: number;
};

/** Same open days / closing times as `lib/working-hours.ts`. */
export const AUTO_STOP_CALENDARS: Record<AutoStopKind, CloseCalendar> = {
  designer: { days: [1, 2, 3, 4, 5, 6], close: 17.5 },
  prepress: { days: [1, 2, 3, 4, 5], close: 16 },
};

/** Running time allowed for a timer started after closing / on a closed day. */
export const AFTER_HOURS_ALLOWANCE_MS = 3 * 3_600_000;
/** How long past the deadline before the cron stops it. */
export const AUTO_STOP_GRACE_MS = 30 * 60_000;

export const AUTO_STOP_NOTE = "Auto-stopped (timer left running)";

type ZonedParts = { y: number; m: number; d: number; hour: number; minute: number; weekday: number };

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function zonedParts(ms: number, timeZone = SHOP_TIME_ZONE): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(ms))) p[part.type] = part.value;
  return {
    y: Number(p.year),
    m: Number(p.month),
    d: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    weekday: WEEKDAYS[p.weekday] ?? 0,
  };
}

/** UTC ms of a wall-clock time (decimal hour) on a shop-local calendar date. */
export function zonedWallToUtcMs(
  y: number,
  m: number,
  d: number,
  decimalHour: number,
  timeZone = SHOP_TIME_ZONE
): number {
  const h = Math.floor(decimalHour);
  const min = Math.round((decimalHour - h) * 60);
  const asUtc = Date.UTC(y, m - 1, d, h, min);
  let guess = asUtc;
  // Two passes settle the zone offset (also across DST changes).
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(guess, timeZone);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.hour, p.minute);
    guess += asUtc - shown;
  }
  return guess;
}

/** When this timer should have been stopped at the latest. */
export function timerDeadlineMs(startedAt: string, kind: AutoStopKind): number | null {
  const startMs = new Date(startedAt).getTime();
  if (Number.isNaN(startMs)) return null;
  const cal = AUTO_STOP_CALENDARS[kind];
  const p = zonedParts(startMs);
  if (cal.days.includes(p.weekday)) {
    const closeMs = zonedWallToUtcMs(p.y, p.m, p.d, cal.close);
    if (startMs < closeMs) return closeMs;
  }
  return startMs + AFTER_HOURS_ALLOWANCE_MS;
}

export type OpenTimer = {
  started_at: string;
  paused_at: string | null;
  activity_type: string | null;
};

/**
 * The `ended_at` to write if this open timer is due for auto-stop at `nowMs`,
 * or null when it may keep running.
 */
export function autoStopEndedAt(timer: OpenTimer, nowMs: number): string | null {
  const kind: AutoStopKind = timer.activity_type === "Prepress" ? "prepress" : "designer";
  const deadline = timerDeadlineMs(timer.started_at, kind);
  if (deadline == null) return null;
  if (nowMs < deadline + AUTO_STOP_GRACE_MS) return null;
  let endMs = deadline;
  if (timer.paused_at) {
    const pausedMs = new Date(timer.paused_at).getTime();
    if (!Number.isNaN(pausedMs)) endMs = Math.min(endMs, pausedMs);
  }
  const startMs = new Date(timer.started_at).getTime();
  return new Date(Math.max(endMs, startMs)).toISOString();
}
