"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ScanNote, ScanProductionNotes } from "@/lib/scan-production-notes";

const KIND_LABEL: Record<ScanNote["kind"], string> = {
  production: "Production note",
  operator: "Operator",
  step: "Step note",
  status: "Status",
};

const KIND_TONE: Record<ScanNote["kind"], string> = {
  production: "bg-amber-50 text-amber-800 ring-amber-200",
  operator: "bg-blue-50 text-blue-800 ring-blue-200",
  step: "bg-slate-100 text-slate-700 ring-slate-200",
  status: "bg-rose-50 text-rose-800 ring-rose-200",
};

/** The operator's choice (open / minimised) is kept on this device for every ticket. */
const COLLAPSE_KEY = "scan-production-notes-collapsed";

function shortWhen(iso: string): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function stepTone(status: string): string {
  const s = status.toLowerCase();
  if (s === "completed" || s === "done") return "bg-emerald-50 text-emerald-800 ring-emerald-200";
  if (s.includes("progress") || s === "active" || s === "running") return "bg-blue-50 text-blue-800 ring-blue-200";
  if (s.includes("pause") || s.includes("hold")) return "bg-amber-50 text-amber-800 ring-amber-200";
  return "bg-slate-50 text-slate-600 ring-slate-200";
}

/**
 * Scan page: the card's production notes and the job's Pulse story (operator
 * comments, step notes, status reasons, machine steps). Hidden when empty.
 */
export function ScanProductionNotes({
  orderId,
  scanBase,
  className,
}: {
  orderId: string;
  scanBase: string;
  className?: string;
}) {
  const [data, setData] = useState<ScanProductionNotes | null>(null);
  const [loading, setLoading] = useState(true);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === "1");
    } catch {
      /* private mode: stays open */
    }
  }, []);

  function toggle() {
    setCollapsed((was) => {
      const next = !was;
      try {
        window.localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setLoading(true);
    fetch(`${scanBase}/production-notes?order_id=${encodeURIComponent(orderId)}`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled) setData(json as ScanProductionNotes | null);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orderId, scanBase]);

  const notes = data?.notes ?? [];
  const steps = data?.steps ?? [];
  if (!loading && notes.length === 0 && steps.length === 0) return null;

  return (
    <div className={cn("shrink-0 border-b border-slate-100 px-4 py-3", className)}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!collapsed}
        className={cn("flex w-full items-center gap-2 text-left", !collapsed && "mb-1.5")}
      >
        <span className="text-[11px] md:text-[12px] font-semibold uppercase tracking-wide text-slate-400">
          Production &amp; operator notes
        </span>
        {!loading && notes.length > 0 ? (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] md:text-[11px] font-semibold text-amber-800">
            {notes.length}
          </span>
        ) : null}
        {data?.pulseStatus ? (
          <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[10px] md:text-[11px] font-semibold text-white">
            Pulse: {data.pulseStatus}
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-[12px] md:text-[13px] font-medium text-slate-500 hover:bg-slate-100">
          {collapsed ? "Show" : "Minimise"}
          <ChevronDown
            className={cn("h-4 w-4 transition-transform", !collapsed && "rotate-180")}
            aria-hidden
          />
        </span>
      </button>

      {collapsed ? null : loading ? (
        <p className="text-[12px] md:text-[13px] text-slate-400">Loading notes…</p>
      ) : (
        <>
          {steps.length > 0 ? (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {steps.map((s, i) => (
                <span
                  key={`${s.machine}-${i}`}
                  className={cn(
                    "rounded-md px-2 py-0.5 text-[11px] md:text-[12px] font-medium ring-1 ring-inset",
                    stepTone(s.status)
                  )}
                  title={[s.operation, s.status, s.completedAt && `done ${shortWhen(s.completedAt)}`]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  {s.machine || s.operation || `Step ${i + 1}`}
                  {s.operator ? ` · ${s.operator}` : ""}
                  {s.status.toLowerCase() === "completed" ? " ✓" : ""}
                </span>
              ))}
            </div>
          ) : null}

          {notes.length > 0 ? (
            <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
              {notes.map((n, i) => (
                <li key={i} className="rounded-lg border border-slate-100 bg-white px-3 py-2">
                  <div className="mb-0.5 flex flex-wrap items-center gap-1.5 text-[11px] md:text-[12px] text-slate-500">
                    <span
                      className={cn(
                        "rounded px-1.5 py-px font-semibold ring-1 ring-inset",
                        KIND_TONE[n.kind]
                      )}
                    >
                      {KIND_LABEL[n.kind]}
                    </span>
                    {n.author ? <span className="font-medium text-slate-700">{n.author}</span> : null}
                    {n.context ? <span>· {n.context}</span> : null}
                    {n.at ? <span className="ml-auto">{shortWhen(n.at)}</span> : null}
                  </div>
                  <p className="whitespace-pre-wrap text-[13px] md:text-[15px] text-slate-900">{n.text}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px] md:text-[13px] text-slate-400">No notes yet.</p>
          )}
        </>
      )}
    </div>
  );
}
