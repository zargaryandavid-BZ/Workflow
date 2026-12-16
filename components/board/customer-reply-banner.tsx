"use client";

import { useState } from "react";
import { Phone, MessageSquareWarning } from "lucide-react";
import { fetchWithAuth } from "@/lib/fetch-with-auth";
import { replyAlertHeadline, type CustomerReplyAlert } from "@/lib/customer-reply-alert";

/** Big red block on the card until somebody answers the customer. */
export function CustomerReplyBanner({
  orderId,
  alert,
  onOpen,
  onHandled,
}: {
  orderId: string;
  alert: CustomerReplyAlert;
  onOpen: () => void;
  onHandled: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const Icon = alert.kind === "call" ? Phone : MessageSquareWarning;

  async function handled() {
    setBusy(true);
    setFailed(false);
    const res = await fetchWithAuth(`/api/orders/${orderId}/customer-reply-handled`, {
      method: "POST",
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) onHandled();
    else setFailed(true);
  }

  return (
    <div
      className="rounded-t-lg bg-red-600 px-3 py-2 text-white"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <button type="button" onClick={onOpen} className="block w-full text-left">
        <span className="flex items-center gap-1.5 text-sm font-extrabold tracking-wide">
          <Icon className="h-4 w-4 shrink-0" strokeWidth={2.75} aria-hidden />
          {replyAlertHeadline(alert.kind)}
        </span>
        <span className="mt-1 line-clamp-4 whitespace-pre-wrap break-words text-sm font-medium">
          “{alert.text}”
        </span>
      </button>
      <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
        <span className="text-red-100">
          {new Date(alert.at).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handled()}
          className="rounded bg-white px-2 py-1 font-bold text-red-700 hover:bg-red-50 disabled:opacity-60"
        >
          {busy ? "Saving…" : failed ? "Not saved, try again" : "I answered them"}
        </button>
      </div>
    </div>
  );
}
