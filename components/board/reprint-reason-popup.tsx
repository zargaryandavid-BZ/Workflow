"use client";

import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { Modal } from "@/components/ui/modal";

const QUICK_PROBLEMS = [
  "Color off",
  "Wrong size / cut",
  "Misprint / smudge",
  "Damaged",
  "Wrong quantity",
  "Customer complaint",
] as const;

/**
 * Reprint Fast button: asks what the problem was before the card goes back
 * (same look as the hold-reason popup). The text is saved in Production notes.
 */
export function ReprintReasonPopup({
  buttonName,
  destinationName,
  saving,
  error,
  onCancel,
  onConfirm,
}: {
  buttonName: string;
  destinationName: string;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  function confirm() {
    const value = reason.trim();
    if (!value) {
      setLocalError("Please write what the problem was.");
      return;
    }
    setLocalError(null);
    onConfirm(value);
  }

  return (
    <Modal open onClose={() => (saving ? undefined : onCancel())}>
      <div className="w-[440px] max-w-full p-5">
        <div className="mb-3 flex items-center gap-2">
          <RotateCcw className="h-5 w-5 text-rose-500" />
          <h2 className="text-base font-semibold text-slate-800">
            {buttonName} — what was the problem?
          </h2>
        </div>
        <p className="mb-3 text-[13px] text-slate-500">
          The job goes back to <span className="font-medium">{destinationName}</span> with
          the <span className="font-medium">Reprint</span> tag. Your note is saved in
          Production notes with your name and the time.
        </p>

        <div className="mb-3 flex flex-wrap gap-1.5">
          {QUICK_PROBLEMS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setReason((prev) => (prev.trim() ? `${prev.trim()}, ${p}` : p))}
              className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 hover:border-rose-400 hover:bg-rose-50"
            >
              {p}
            </button>
          ))}
        </div>

        <textarea
          autoFocus
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={4}
          placeholder="Describe the problem…"
          className="w-full resize-none rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-rose-400 focus:outline-none"
        />

        {localError || error ? (
          <p className="mt-1 text-[12px] font-medium text-rose-600">{localError ?? error}</p>
        ) : null}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="rounded-md border border-slate-300 bg-white px-4 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={saving}
            className="rounded-md bg-rose-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
          >
            {saving ? "Sending…" : `Send to ${destinationName}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
