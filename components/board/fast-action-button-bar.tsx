"use client";

import { useState } from "react";
import { ArrowRight, Loader2, RotateCcw } from "lucide-react";
import { ReprintReasonPopup } from "./reprint-reason-popup";
import {
  FAST_ACTION_COLOR_CLASSES,
  filterFastActionButtons,
  isFastActionButtonColor,
} from "@/lib/fast-action-buttons";
import { cn } from "@/lib/utils";
import type { FastActionButton, Role } from "@/lib/types";

interface FastActionButtonBarProps {
  buttons: FastActionButton[];
  currentColumnId: string;
  orderId: string;
  role: Role;
  userId?: string;
  onSuccess: (info: { destinationColumnId: string; destinationName: string }) => void;
  onError: (message: string) => void;
}

export function FastActionButtonBar({
  buttons,
  currentColumnId,
  orderId,
  role,
  userId,
  onSuccess,
  onError,
}: FastActionButtonBarProps) {
  const visible = filterFastActionButtons(buttons, currentColumnId, role, userId);
  if (visible.length === 0) return null;

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-slate-200 p-3">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
        Fast Buttons
      </p>
      <div className="flex min-w-0 flex-col gap-1.5">
        {visible.map((btn) => (
          <FastActionButtonPill
            key={btn.id}
            button={btn}
            orderId={orderId}
            onSuccess={onSuccess}
            onError={onError}
          />
        ))}
      </div>
    </div>
  );
}

function FastActionButtonPill({
  button,
  orderId,
  onSuccess,
  onError,
}: {
  button: FastActionButton;
  orderId: string;
  onSuccess: (info: { destinationColumnId: string; destinationName: string }) => void;
  onError: (message: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [askReason, setAskReason] = useState(false);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const color = isFastActionButtonColor(button.color) ? button.color : "blue";
  const isReprint = button.reprint === true;

  function handleClick() {
    if (loading) return;
    if (isReprint) {
      setReasonError(null);
      setAskReason(true);
      return;
    }
    void run();
  }

  async function run(reason?: string) {
    if (loading) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/fast-action-buttons/${button.id}/trigger`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order_id: orderId, ...(reason ? { reason } : {}) }),
        }
      );
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        const msg = json.error ?? "Could not move card. Please try again.";
        if (reason) setReasonError(msg);
        else onError(msg);
        return;
      }
      setAskReason(false);
      onSuccess({
        destinationColumnId: button.destination_column_id ?? "",
        destinationName: button.destination_column?.name ?? "new column",
      });
    } catch {
      onError("Could not move card. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
    {askReason ? (
      <ReprintReasonPopup
        buttonName={button.name}
        destinationName={button.destination_column?.name ?? "Prepress"}
        saving={loading}
        error={reasonError}
        onCancel={() => setAskReason(false)}
        onConfirm={(r) => void run(r)}
      />
    ) : null}
    <button
      type="button"
      onClick={handleClick}
      disabled={loading}
      className={cn(
        "inline-flex w-full min-w-0 items-center justify-center gap-1.5 rounded-md px-3 py-1 text-center text-xs font-medium break-words transition-opacity disabled:opacity-50",
        FAST_ACTION_COLOR_CLASSES[color]
      )}
    >
      {loading ? (
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
      ) : isReprint ? (
        <RotateCcw className="h-2.5 w-2.5" />
      ) : (
        <ArrowRight className="h-2.5 w-2.5" />
      )}
      {button.name}
    </button>
    </>
  );
}
