/**
 * CRM / Workflow due-date helpers.
 *
 * BazaarPrinting CRM modes:
 * - fixed: absolute YYYY-MM-DD calendar due
 * - after_approval: N working days (Mon–Fri) after confirm/production;
 *   calendar due may be empty until CRM materializes it
 */

export type DueDateMode = "fixed" | "after_approval";
export type DueDateStatus = "set" | "pending_approval" | "none";

export interface WebhookDueFields {
  due_date?: string | null;
  due_date_mode?: string | null;
  due_processing_days?: number | string | null;
  due_anchor_at?: string | null;
  due_date_label?: string | null;
  due_date_status?: string | null;
}

/** Stored on `orders.specs` for relative / CRM due metadata. */
export interface OrderDueSpecs {
  due_date_mode?: DueDateMode | null;
  due_processing_days?: number | null;
  due_anchor_at?: string | null;
  due_date_label?: string | null;
  due_date_status?: DueDateStatus | null;
  /**
   * "approval" once the after-approval clock was started by the customer's
   * approval (or a staff move past approval). Until then any calendar date is
   * the source's estimate from order time and gets re-anchored at approval.
   */
  due_anchor_source?: "approval" | null;
}

export interface ResolvedWebhookDue {
  /** Absolute production due (`orders.due_date`), or null when not materialized. */
  dueDate: string | null;
  specs: OrderDueSpecs;
}

export const DEFAULT_PROCESSING_DAYS = 5;

/** Local calendar YYYY-MM-DD for an instant (server/local timezone). */
export function localYmdFromInstant(at: Date | string = new Date()): string {
  const date = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(date.getTime())) {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function afterApprovalLabel(days: number): string {
  return `${days} working day${days === 1 ? "" : "s"} after approval`;
}

export interface MaterializedDue {
  dueDate: string;
  specs: OrderDueSpecs;
}

/**
 * When mode is after_approval and still pending, compute the calendar due from
 * the approval (or production) local day + N working days.
 */
export function materializeAfterApprovalDue(
  specs: unknown,
  _currentDueDate?: string | null,
  anchorAt: Date | string = new Date()
): MaterializedDue | null {
  const due = readOrderDueSpecs(specs);
  if (due.due_date_mode !== "after_approval") return null;
  // Real approval already anchored the clock — keep CRM / prior materialize.
  // A preview calendar date while still pending is not an anchor; replace it.
  if (due.due_anchor_at?.trim() && due.due_date_status === "set") return null;

  const days = due.due_processing_days ?? DEFAULT_PROCESSING_DAYS;
  if (days < 1) return null;

  const anchorIso =
    typeof anchorAt === "string" ? anchorAt : anchorAt.toISOString();
  const anchorYmd = localYmdFromInstant(anchorAt);
  const dueDate = addWorkingDays(anchorYmd, days);

  return {
    dueDate,
    specs: {
      ...due,
      due_date_mode: "after_approval",
      due_processing_days: days,
      due_anchor_at: anchorIso,
      due_date_status: "set",
      due_date_label: afterApprovalLabel(days),
    },
  };
}

/**
 * After materialization, changing N recomputes from the same anchor day.
 * If still pending, only updates the relative fields (no calendar date).
 */
export function recomputeDueFromProcessingDays(
  specs: unknown,
  currentDueDate: string | null | undefined,
  nextDays: number
): { dueDate: string | null; specs: OrderDueSpecs } | null {
  const days = Math.floor(nextDays);
  if (!Number.isFinite(days) || days < 1) return null;

  const due = readOrderDueSpecs(specs);
  const mode = due.due_date_mode ?? "after_approval";
  if (mode !== "after_approval") return null;

  const label = afterApprovalLabel(days);

  if (due.due_date_status === "set" || Boolean(currentDueDate?.trim())) {
    const anchorYmd = due.due_anchor_at
      ? localYmdFromInstant(due.due_anchor_at)
      : localYmdFromInstant();
    return {
      dueDate: addWorkingDays(anchorYmd, days),
      specs: {
        ...due,
        due_date_mode: "after_approval",
        due_processing_days: days,
        due_date_status: "set",
        due_date_label: label,
        due_anchor_at: due.due_anchor_at ?? new Date().toISOString(),
      },
    };
  }

  return {
    dueDate: null,
    specs: {
      ...due,
      due_date_mode: "after_approval",
      due_processing_days: days,
      due_date_status: "pending_approval",
      due_date_label: label,
    },
  };
}

/** Build specs for staff create/edit of due mode. */
export function buildStaffDueSpecs(input: {
  mode: DueDateMode;
  dueDate?: string | null;
  processingDays?: number | null;
  previousSpecs?: unknown;
}): { dueDate: string | null; specs: OrderDueSpecs } {
  const previous = readOrderDueSpecs(input.previousSpecs);

  if (input.mode === "fixed") {
    const dueDate = parseAbsoluteDue(input.dueDate);
    return {
      dueDate,
      specs: {
        due_date_mode: "fixed",
        due_processing_days: null,
        due_anchor_at: null,
        due_date_label: null,
        due_date_status: dueDate ? "set" : "none",
      },
    };
  }

  const days =
    normalizeDueProcessingDays(input.processingDays) ??
    previous.due_processing_days ??
    DEFAULT_PROCESSING_DAYS;
  const safeDays = Math.max(1, days);

  const existingAbsolute = parseAbsoluteDue(input.dueDate);
  if (previous.due_date_status === "set" || existingAbsolute) {
    // Days unchanged + existing calendar date → keep date (avoid shifting on save).
    if (
      existingAbsolute &&
      previous.due_processing_days === safeDays &&
      previous.due_date_status === "set"
    ) {
      return {
        dueDate: existingAbsolute,
        specs: {
          ...previous,
          due_date_mode: "after_approval",
          due_processing_days: safeDays,
          due_date_status: "set",
          due_date_label: afterApprovalLabel(safeDays),
        },
      };
    }
    const recomputed = recomputeDueFromProcessingDays(
      {
        ...previous,
        due_date_mode: "after_approval",
        due_date_status: "set",
      },
      input.dueDate,
      safeDays
    );
    if (recomputed) return recomputed;
  }

  return {
    dueDate: null,
    specs: {
      due_date_mode: "after_approval",
      due_processing_days: safeDays,
      due_anchor_at: null,
      due_date_label: afterApprovalLabel(safeDays),
      due_date_status: "pending_approval",
    },
  };
}

/** Merge due specs into order.specs without dropping other keys. */
export function mergeDueSpecsIntoOrderSpecs(
  existingSpecs: unknown,
  dueSpecs: OrderDueSpecs
): Record<string, unknown> {
  const base =
    existingSpecs && typeof existingSpecs === "object"
      ? { ...(existingSpecs as Record<string, unknown>) }
      : {};
  for (const key of [
    "due_date_mode",
    "due_processing_days",
    "due_anchor_at",
    "due_date_label",
    "due_date_status",
    "due_anchor_source",
  ] as const) {
    const value = dueSpecs[key];
    if (value === null) {
      delete base[key];
    } else if (value !== undefined) {
      base[key] = value;
    }
  }
  return base;
}

export function normalizeDueDateMode(
  raw: unknown,
  hasAbsoluteDue: boolean
): DueDateMode | null {
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (v === "fixed" || v === "after_approval") return v;
  }
  // Backward compat: absolute date only → fixed; empty → unknown/none
  if (hasAbsoluteDue) return "fixed";
  return null;
}

export function normalizeDueProcessingDays(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

export function normalizeDueDateStatus(
  raw: unknown,
  opts: {
    dueDate: string | null;
    mode: DueDateMode | null;
    processingDays: number | null;
  }
): DueDateStatus {
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (v === "set" || v === "pending_approval" || v === "none") return v;
  }
  if (opts.dueDate) return "set";
  if (opts.mode === "after_approval" || opts.processingDays != null) {
    return "pending_approval";
  }
  return "none";
}

function parseAbsoluteDue(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 10);
}

/**
 * Map CRM webhook due fields → Workflow due_date + specs.
 * Does not invent a calendar date when CRM sends an empty due_date.
 */
export function resolveWebhookDue(body: WebhookDueFields): ResolvedWebhookDue {
  const dueDate = parseAbsoluteDue(body.due_date);
  const mode = normalizeDueDateMode(body.due_date_mode, Boolean(dueDate));
  const processingDays = normalizeDueProcessingDays(body.due_processing_days);
  const status = normalizeDueDateStatus(body.due_date_status, {
    dueDate,
    mode,
    processingDays,
  });

  const label =
    typeof body.due_date_label === "string" && body.due_date_label.trim()
      ? body.due_date_label.trim()
      : null;

  const anchor =
    typeof body.due_anchor_at === "string" && body.due_anchor_at.trim()
      ? body.due_anchor_at.trim()
      : null;

  const specs: OrderDueSpecs = {};

  if (status === "set" || dueDate) {
    specs.due_date_status = "set";
    if (mode) specs.due_date_mode = mode;
    if (processingDays != null) specs.due_processing_days = processingDays;
    if (anchor) specs.due_anchor_at = anchor;
    if (label) specs.due_date_label = label;
    return { dueDate, specs };
  }

  if (mode === "after_approval" || status === "pending_approval") {
    const days = processingDays ?? DEFAULT_PROCESSING_DAYS;
    specs.due_date_mode = "after_approval";
    specs.due_processing_days = days;
    specs.due_date_status = "pending_approval";
    specs.due_date_label =
      label ?? `${days} working day${days === 1 ? "" : "s"} after approval`;
    if (anchor) specs.due_anchor_at = anchor;
    return { dueDate: null, specs };
  }

  if (mode === "fixed" && !dueDate) {
    specs.due_date_mode = "fixed";
    specs.due_date_status = "none";
    if (label) specs.due_date_label = label;
    return { dueDate: null, specs };
  }

  specs.due_date_status = "none";
  return { dueDate: null, specs };
}

/**
 * Weekdays the shop is closed; they don't count as working days.
 * US federal holidays (observed day) plus Dec 31, 2026 (Hayk 2026-12-30).
 * Same list as the website's packages/api businessDays.ts and the CRM's
 * lib/utils/business-days.ts. Keep the three in step.
 */
export const SHOP_CLOSED_DAYS: ReadonlySet<string> = new Set([
  // 2025
  "2025-01-01",
  "2025-01-20",
  "2025-02-17",
  "2025-05-26",
  "2025-06-19",
  "2025-07-04",
  "2025-09-01",
  "2025-10-13",
  "2025-11-11",
  "2025-11-27",
  "2025-12-25",
  // 2026
  "2026-01-01",
  "2026-01-19",
  "2026-02-16",
  "2026-05-25",
  "2026-06-19",
  "2026-07-03",
  "2026-09-07",
  "2026-10-12",
  "2026-11-11",
  "2026-11-26",
  "2026-12-25",
  "2026-12-31", // extra day off
  // 2027
  "2027-01-01",
  "2027-01-18",
  "2027-02-15",
  "2027-05-31",
  "2027-06-18",
  "2027-07-05",
  "2027-09-06",
  "2027-10-11",
  "2027-11-11",
  "2027-11-25",
  "2027-12-24",
]);

/**
 * Mon–Fri, skipping SHOP_CLOSED_DAYS. Start from the anchor's local calendar
 * day, then add N working days.
 */
export function addWorkingDays(
  startDateYmd: string,
  workingDays: number
): string {
  const y = Number(startDateYmd.slice(0, 4));
  const m = Number(startDateYmd.slice(5, 7)) - 1;
  const d = Number(startDateYmd.slice(8, 10));
  const date = new Date(y, m, d);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid date: ${startDateYmd}`);
  }

  let remaining = Math.max(0, Math.floor(workingDays));
  while (remaining > 0) {
    date.setDate(date.getDate() + 1);
    const day = date.getDay(); // 0 Sun … 6 Sat
    if (day === 0 || day === 6) continue;
    if (SHOP_CLOSED_DAYS.has(localYmdFromInstant(date))) continue;
    remaining -= 1;
  }

  const yy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function readOrderDueSpecs(specs: unknown): OrderDueSpecs {
  if (!specs || typeof specs !== "object") return {};
  const s = specs as Record<string, unknown>;
  const mode = normalizeDueDateMode(s.due_date_mode, false);
  const processingDays = normalizeDueProcessingDays(s.due_processing_days);
  const status =
    typeof s.due_date_status === "string"
      ? normalizeDueDateStatus(s.due_date_status, {
          dueDate: null,
          mode,
          processingDays,
        })
      : null;
  const label =
    typeof s.due_date_label === "string" && s.due_date_label.trim()
      ? s.due_date_label.trim()
      : null;
  const anchor =
    typeof s.due_anchor_at === "string" && s.due_anchor_at.trim()
      ? s.due_anchor_at.trim()
      : null;

  return {
    ...(mode ? { due_date_mode: mode } : {}),
    ...(processingDays != null ? { due_processing_days: processingDays } : {}),
    ...(status ? { due_date_status: status } : {}),
    ...(label ? { due_date_label: label } : {}),
    ...(anchor ? { due_anchor_at: anchor } : {}),
    ...(s.due_anchor_source === "approval"
      ? { due_anchor_source: "approval" as const }
      : {}),
  };
}

/** True once approval (or a move past approval) started the after-approval clock. */
export function isApprovalAnchoredDue(specs: unknown): boolean {
  return readOrderDueSpecs(specs).due_anchor_source === "approval";
}

/** Bazaar's business calendar day (Los Angeles) for an instant. */
export function businessYmdFromInstant(at: Date | string = new Date()): string {
  const date = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(date.getTime())) return localYmdFromInstant(new Date());
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Hayk 2026-11-24 (order 15815): "N working days after approval" must count
 * from the customer's APPROVAL, not from when the order was placed. The CRM /
 * portal send a calendar date anchored at order time; at approval we restart
 * the clock: approval day + N working days.
 *
 * Returns null (leave the card alone) when:
 * - the order is not after-approval mode (fixed dates are never touched),
 * - the clock was already anchored at an approval (re-proofs don't push it),
 * - staff set the due date by hand in Workflow (staff value wins),
 * - the new date would be EARLIER than the current one (never shorten).
 */
export function anchorDueAtApproval(
  specs: unknown,
  currentDueDate: string | null | undefined,
  approvedAt: Date | string = new Date()
): MaterializedDue | null {
  const due = readOrderDueSpecs(specs);
  if (due.due_date_mode !== "after_approval") return null;
  if (due.due_anchor_source === "approval") return null;
  const raw = (specs ?? {}) as Record<string, unknown>;
  if (
    typeof raw.due_staff_edited_at === "string" &&
    raw.due_staff_edited_at.trim()
  ) {
    return null;
  }
  const days = due.due_processing_days ?? DEFAULT_PROCESSING_DAYS;
  if (days < 1) return null;

  const anchorIso =
    typeof approvedAt === "string" ? approvedAt : approvedAt.toISOString();
  const dueDate = addWorkingDays(businessYmdFromInstant(approvedAt), days);
  // A pending preview date is only an estimate — never blocks the anchor.
  const current =
    due.due_date_status !== "pending_approval" && currentDueDate?.trim()
      ? currentDueDate.trim().slice(0, 10)
      : null;
  if (current && dueDate < current) return null;

  return {
    dueDate,
    specs: {
      ...due,
      due_date_mode: "after_approval",
      due_processing_days: days,
      due_anchor_at: anchorIso,
      due_date_status: "set",
      due_date_label: afterApprovalLabel(days),
      due_anchor_source: "approval",
    },
  };
}

/**
 * A job that is past approval must never be without a due date — Pulse sorts
 * undated jobs last, so they sit there unseen (order 16083, 2026-12-16: an
 * exact reorder arrived with no date and had no approval step to start one).
 *
 * Same rule as anchorDueAtApproval, but a card with NO calendar date counts as
 * "N working days after approval" (default 5) whatever its mode says. A card
 * that has a date keeps the normal rules (fixed dates are never touched).
 */
export function ensureDuePastApproval(
  specs: unknown,
  currentDueDate: string | null | undefined,
  at: Date | string = new Date()
): MaterializedDue | null {
  if (currentDueDate?.trim()) return anchorDueAtApproval(specs, currentDueDate, at);
  const base =
    specs && typeof specs === "object" ? (specs as Record<string, unknown>) : {};
  return anchorDueAtApproval(
    { ...base, due_date_mode: "after_approval" },
    null,
    at
  );
}

/** Human label for board / PDF / emails. Prefer absolute date when set. */
export function formatOrderDueDisplay(
  dueDate: string | null | undefined,
  specs: unknown,
  formatAbsolute: (ymd: string) => string
): string {
  if (dueDate?.trim()) return formatAbsolute(dueDate.trim().slice(0, 10));
  const due = readOrderDueSpecs(specs);
  if (due.due_date_label) return due.due_date_label;
  if (
    due.due_date_status === "pending_approval" ||
    due.due_date_mode === "after_approval"
  ) {
    const days = due.due_processing_days ?? DEFAULT_PROCESSING_DAYS;
    return `${days} working day${days === 1 ? "" : "s"} after approval`;
  }
  return "—";
}

export function isAfterApprovalDueMode(specs: unknown): boolean {
  const due = readOrderDueSpecs(specs);
  return (
    due.due_date_mode === "after_approval" ||
    due.due_date_status === "pending_approval"
  );
}

export function isPendingAfterApprovalDue(
  dueDate: string | null | undefined,
  specs: unknown
): boolean {
  const due = readOrderDueSpecs(specs);
  // Preview calendar dates stay pending until approval anchors the clock.
  if (due.due_date_status === "pending_approval") return true;
  if (dueDate?.trim()) return false;
  return due.due_date_mode === "after_approval";
}

/** Late/due-soon must wait until approval when the job is still after-approval. */
export function holdAfterApprovalLateChip(
  dueDate: string | null | undefined,
  specs: unknown,
  awaitingCustomerApproval?: boolean
): boolean {
  return (
    isPendingAfterApprovalDue(dueDate, specs) ||
    (Boolean(awaitingCustomerApproval) &&
      isAfterApprovalDueMode(specs) &&
      // Already approved once → the clock is running, show the real date.
      !isApprovalAnchoredDue(specs))
  );
}

/** Short chip text for board cards. */
export function formatPendingDueChipLabel(specs: unknown): string {
  const due = readOrderDueSpecs(specs);
  if (due.due_date_label) {
    // Prefer a compact form when the CRM label is long.
    const days = due.due_processing_days;
    if (days != null && /working day/i.test(due.due_date_label)) {
      return `${days} wd after approval`;
    }
    if (due.due_date_label.length <= 28) return due.due_date_label;
  }
  const days = due.due_processing_days ?? DEFAULT_PROCESSING_DAYS;
  return `${days} wd after approval`;
}
