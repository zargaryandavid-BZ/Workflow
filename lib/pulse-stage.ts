/**
 * Where a job is in Pulse (the production floor app), as a short card tag.
 * Hayk 2026-11-30: "show on the Workflow card which stage the job is in Pulse".
 *
 * Input = one job from Pulse's read-only share board (dashboard_share_board):
 * Pulse job number = the Workflow card title (e.g. "15828-1").
 * Pure + dependency-free so it runs under the node test runner.
 */

export interface PulseShareStep {
  machine?: string | null;
  operation?: string | null;
  status?: string | null; // pending | active | paused | completed | skipped
  startedAt?: string | null;
}

export interface PulseShareJob {
  orderId?: string | null;
  status?: string | null;
  currentStep?: number | null;
  steps?: PulseShareStep[] | null;
}

export type PulseStageTone = "running" | "paused" | "waiting" | "hold" | "done" | "prepress";

export interface PulseStage {
  label: string;
  tone: PulseStageTone;
}

const PREPRESS = new Set([
  "prepress",
  "prepress-active",
  "prepress-paused",
  "pending-account-manager",
]);

function cleanMachine(name: string | null | undefined): string {
  const m = String(name ?? "").trim();
  if (!m || /^any machine$/i.test(m)) return "";
  return m;
}

export function pulseStageFor(job: PulseShareJob | null | undefined): PulseStage | null {
  if (!job) return null;
  const status = String(job.status ?? "").trim().toLowerCase();
  if (!status) return null;
  if (PREPRESS.has(status)) {
    if (status === "prepress-active") return { label: "Prepress · working", tone: "running" };
    if (status === "prepress-paused") return { label: "Prepress · paused", tone: "paused" };
    if (status === "pending-account-manager") return { label: "Prepress · needs account mgr", tone: "hold" };
    return { label: "Prepress", tone: "prepress" };
  }
  if (status === "on-hold") return { label: "On hold", tone: "hold" };
  if (status === "qc-checkout") return { label: "QC check", tone: "waiting" };
  if (status === "qc-failed") return { label: "QC failed", tone: "hold" };
  if (status === "ready-to-ship") return { label: "Ready to ship", tone: "done" };

  const steps = Array.isArray(job.steps) ? job.steps : [];
  if (steps.length === 0) return { label: "Waiting for route", tone: "waiting" };
  const live =
    steps.find((s) => s.status === "active") ??
    steps.find((s) => s.status === "paused");
  if (live) {
    const m = cleanMachine(live.machine) || "machine";
    return live.status === "active"
      ? { label: `${m} · running`, tone: "running" }
      : { label: `${m} · paused`, tone: "paused" };
  }
  const next = steps.find((s) => s.status !== "completed" && s.status !== "skipped");
  if (!next) return { label: "Floor steps done", tone: "done" };
  const m = cleanMachine(next.machine);
  return m ? { label: `Next: ${m}`, tone: "waiting" } : { label: "Pick next machine", tone: "waiting" };
}

/** Pulse job list → { card title: stage }. */
export function pulseStagesByTitle(jobs: PulseShareJob[] | null | undefined): Record<string, PulseStage> {
  const out: Record<string, PulseStage> = {};
  for (const j of jobs ?? []) {
    const key = String(j.orderId ?? "").trim();
    if (!key) continue;
    const s = pulseStageFor(j);
    if (s) out[key] = s;
  }
  return out;
}
