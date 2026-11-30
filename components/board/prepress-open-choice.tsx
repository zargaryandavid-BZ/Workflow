"use client";

import { Play, Search, Eye, CornerUpLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { useActiveTimer } from "@/components/time/active-timer-context";
import { formatDuration } from "@/lib/time-tracking";

/**
 * Prepress opens a card → "Start working on it" or "Quick check" (Hayk 2026-11-30).
 * Start runs the Prepress timer (the job he was on pauses by itself). Quick check is for
 * "someone came and asked about this job": the job he was on pauses, the look is timed and
 * logged as "Quick check", and closing the card (or Back) puts him back on his job.
 */
export function PrepressOpenChoice({
  orderTitle,
  canStart,
  canJustLook,
  runningTitle,
  onStart,
  onQuick,
  onLook,
  onCancel,
}: {
  orderTitle: string;
  canStart: boolean;
  canJustLook: boolean;
  runningTitle: string | null;
  onStart: () => void;
  onQuick: () => void;
  onLook: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/40 p-4"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-sm space-y-2 rounded-xl bg-white p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="What are you doing on this job?"
      >
        <h3 className="text-base font-semibold text-slate-900">{orderTitle}</h3>
        <p className="text-sm text-slate-500">What are you doing on this job?</p>
        {runningTitle ? (
          <p className="text-xs font-medium text-amber-700">
            You&rsquo;re on {runningTitle} — it pauses by itself.
          </p>
        ) : null}
        {canStart ? (
          <button
            type="button"
            onClick={onStart}
            className="flex w-full items-start gap-2 rounded-lg bg-emerald-600 px-3 py-2.5 text-left text-white hover:bg-emerald-700"
          >
            <Play className="mt-0.5 h-4 w-4 fill-current" />
            <span>
              <span className="block text-sm font-semibold">Start working on it</span>
              <span className="block text-xs text-emerald-100">Prepress timer runs on this job</span>
            </span>
          </button>
        ) : null}
        <button
          type="button"
          onClick={onQuick}
          className="flex w-full items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-left text-blue-800 hover:bg-blue-100"
        >
          <Search className="mt-0.5 h-4 w-4" />
          <span>
            <span className="block text-sm font-semibold">Quick check</span>
            <span className="block text-xs text-blue-600">
              Someone asked about it{runningTitle ? " — you go back to your job when you close it" : " — logged as a quick check"}
            </span>
          </span>
        </button>
        {canJustLook ? (
          <button
            type="button"
            onClick={onLook}
            className="flex w-full items-start gap-2 rounded-lg border border-slate-200 px-3 py-2.5 text-left text-slate-700 hover:bg-slate-50"
          >
            <Eye className="mt-0.5 h-4 w-4" />
            <span>
              <span className="block text-sm font-semibold">Just look</span>
              <span className="block text-xs text-slate-500">Admin — nothing is timed</span>
            </span>
          </button>
        ) : null}
        <button
          type="button"
          onClick={onCancel}
          className="w-full rounded-lg px-3 py-1.5 text-sm font-medium text-slate-500 hover:text-slate-700"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Floating "Quick check on X · 0:42 · Back to Y" bar while a quick check runs. */
export function PrepressQuickCheckBar({ onStartWork }: { onStartWork?: (orderId: string) => void }) {
  const t = useActiveTimer();
  const q = t.quickCheck;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!q) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [q]);
  if (!q) return null;
  const secs = Math.max(0, Math.floor((now - Date.parse(q.startedAt)) / 1000));
  return (
    <div className="fixed inset-x-0 bottom-6 z-[125] flex justify-center px-4">
      <div className="flex items-center gap-2 rounded-full bg-blue-700 py-1.5 pl-4 pr-1.5 text-sm text-white shadow-xl">
        <Search className="h-4 w-4" />
        <span>
          Quick check on <b>{q.orderTitle || "this job"}</b> · <span className="tabular-nums">{formatDuration(secs)}</span>
        </span>
        <button
          type="button"
          onClick={() => void t.endQuickCheck({ resume: true })}
          className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50"
        >
          <CornerUpLeft className="h-3.5 w-3.5" />
          {q.resumeEntryId ? `Back to ${q.resumeTitle || "my job"}` : "Done"}
        </button>
        {onStartWork ? (
          <button
            type="button"
            onClick={() => onStartWork(q.orderId)}
            className="rounded-full bg-emerald-500 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-600"
          >
            Start working on it
          </button>
        ) : null}
      </div>
    </div>
  );
}
