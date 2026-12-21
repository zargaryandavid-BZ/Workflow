/**
 * Scan page "Production & operator notes": Workflow production notes plus the
 * job's story from Pulse (operator comments, step notes, status reasons,
 * machine steps). Pure — shapes data only, so it runs under `node --test`.
 */

export type ScanNote = {
  /** "Production note" (Workflow), "Operator" (Pulse comment), "Step note", "Status". */
  kind: "production" | "operator" | "step" | "status";
  author: string;
  text: string;
  /** ISO time, or "" when unknown. */
  at: string;
  /** Machine / operation for step notes, "from → to" for status notes. */
  context?: string;
};

export type ScanPulseStep = {
  machine: string;
  operation: string;
  status: string;
  operator: string;
  startedAt: string;
  completedAt: string;
};

export type ScanProductionNotes = {
  notes: ScanNote[];
  steps: ScanPulseStep[];
  pulseStatus: string | null;
  /** False when PULSE_SHARE_TOKEN is not set (no Pulse data at all). */
  pulseConfigured: boolean;
  /** True when Pulse answered (null RPC result = job not in Pulse or RPC missing). */
  pulseFound: boolean;
};

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const isoOrEmpty = (v: unknown): string => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : "";
};

/** Pulse statuses read as words: "in-production" → "In production". */
export function pulseStatusLabel(status: unknown): string {
  const s = str(status).replace(/[-_]+/g, " ");
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

/** Shape the `dashboard_share_order_notes` RPC result (tolerant of junk / null). */
export function pulseOrderNotes(raw: unknown): {
  found: boolean;
  status: string | null;
  steps: ScanPulseStep[];
  notes: ScanNote[];
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { found: false, status: null, steps: [], notes: [] };
  }
  const r = raw as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

  const steps: ScanPulseStep[] = arr(r.steps).map((s) => ({
    machine: str(s.machine),
    operation: str(s.operation),
    status: str(s.status),
    operator: str(s.operator),
    startedAt: isoOrEmpty(s.startedAt),
    completedAt: isoOrEmpty(s.completedAt),
  }));

  const notes: ScanNote[] = [];
  for (const c of arr(r.comments)) {
    const text = str(c.body);
    if (text) notes.push({ kind: "operator", author: str(c.author), text, at: isoOrEmpty(c.at) });
  }
  for (const s of arr(r.steps)) {
    const text = str(s.notes);
    // Pulse writes "break…" into step notes while an operator is on break — not a job note.
    if (!text || /^break/i.test(text)) continue;
    const context = [str(s.machine), str(s.operation)].filter(Boolean).join(" · ");
    notes.push({
      kind: "step",
      author: str(s.operator),
      text,
      at: isoOrEmpty(s.completedAt) || isoOrEmpty(s.startedAt),
      ...(context ? { context } : {}),
    });
  }
  for (const h of arr(r.statusNotes)) {
    const text = str(h.reason);
    if (!text) continue;
    const context = [pulseStatusLabel(h.from), pulseStatusLabel(h.to)].filter(Boolean).join(" → ");
    notes.push({
      kind: "status",
      author: str(h.by),
      text,
      at: isoOrEmpty(h.at),
      ...(context ? { context } : {}),
    });
  }

  return { found: true, status: pulseStatusLabel(r.status) || null, steps, notes };
}

/** Oldest first; undated notes go last. */
export function sortScanNotes(notes: ScanNote[]): ScanNote[] {
  return [...notes].sort((a, b) => {
    if (!a.at && !b.at) return 0;
    if (!a.at) return 1;
    if (!b.at) return -1;
    return a.at.localeCompare(b.at);
  });
}
