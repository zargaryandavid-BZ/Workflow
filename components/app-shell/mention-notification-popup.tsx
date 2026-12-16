"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { createClient } from "@/lib/supabase/client";
import { fetchRetryingStale404 } from "@/lib/fetch-with-auth";
import { cn } from "@/lib/utils";
import type { UserNotification } from "@/lib/user-notifications";

function asNotification(row: Record<string, unknown>): UserNotification | null {
  if (typeof row.id !== "string" || typeof row.user_id !== "string") return null;
  if (typeof row.type !== "string") return null;
  return {
    id: row.id,
    tenant_id: typeof row.tenant_id === "string" ? row.tenant_id : "",
    user_id: row.user_id,
    type: row.type,
    title: typeof row.title === "string" ? row.title : "",
    body: typeof row.body === "string" ? row.body : null,
    order_id: typeof row.order_id === "string" ? row.order_id : null,
    actor_id: typeof row.actor_id === "string" ? row.actor_id : null,
    actor_name: typeof row.actor_name === "string" ? row.actor_name : null,
    read_at: typeof row.read_at === "string" ? row.read_at : null,
    created_at: typeof row.created_at === "string" ? row.created_at : "",
  };
}

// Must-acknowledge @mention pop-up (Hayk 2026-12-10). Every unread @mention
// (last 30 days) pops up and stays until the teammate clicks "Seen" (or opens
// the job). There is no skip: the old "Keep unread" button and the 24-hour
// window let mentions slip by unseen. Realtime pops new ones instantly; a
// one-minute re-check and a re-check when the tab regains focus catch any the
// live connection missed.
const RECHECK_MS = 60 * 1000;

export function MentionNotificationPopup({
  userId,
}: {
  userId: string;
}) {
  const router = useRouter();
  const [queue, setQueue] = useState<UserNotification[]>([]);
  const current = queue[0] ?? null;

  const enqueue = useCallback(
    (n: UserNotification) => {
      // Only the mentioned teammate — never the person who wrote the note.
      if (n.type !== "note_mention" && n.type !== "customer_reply") return;
      if (n.user_id !== userId) return;
      if (n.actor_id && n.actor_id === userId) return;
      if (n.read_at) return;
      setQueue((prev) =>
        prev.some((x) => x.id === n.id) ? prev : [...prev, n]
      );
    },
    [userId]
  );

  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    const load = () => {
      void fetchRetryingStale404("/api/user-notifications?unread_mentions=1", {
        cache: "no-store",
      })
        .then(async (res) => {
          if (!res.ok || stopped) return;
          const json = (await res.json()) as { notifications?: UserNotification[] };
          for (const n of json.notifications ?? []) enqueue(n);
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, RECHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [userId, enqueue]);

  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    async function bind() {
      const { data: sessionData } = await supabase.auth.getSession();
      if (cancelled) return;
      const token = sessionData.session?.access_token;
      if (token) await supabase.realtime.setAuth(token);
      if (cancelled) return;

      channel = supabase
        .channel(`note-mention-popup-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "user_notifications",
            filter: `user_id=eq.${userId}`,
          },
          (payload: { new?: unknown }) => {
            const n = asNotification(
              (payload.new ?? {}) as Record<string, unknown>
            );
            if (n) enqueue(n);
          }
        )
        .subscribe();
    }

    void bind();
    return () => {
      cancelled = true;
      if (channel) supabase.removeChannel(channel);
    };
  }, [userId, enqueue]);

  function dismiss() {
    const id = current?.id;
    setQueue((prev) => prev.slice(1));
    if (id) {
      void fetchRetryingStale404(`/api/user-notifications/${id}`, {
        method: "PATCH",
      }).catch(() => undefined);
    }
  }

  function openJob() {
    const orderId = current?.order_id;
    dismiss();
    if (orderId) {
      router.push(`/board?order=${encodeURIComponent(orderId)}`);
    }
  }

  if (!current || typeof document === "undefined") return null;
  // A customer texted back: same must-acknowledge pop-up, in red.
  const isReply = current.type === "customer_reply";

  return createPortal(
    <div
      className="fixed left-0 top-0 z-[220] flex h-[100dvh] w-screen items-center justify-center bg-black/60 p-4"
      role="presentation"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="mention-popup-title"
        className={cn(
          "relative mx-auto w-full max-w-xl overflow-hidden rounded-2xl border-4 bg-white shadow-2xl",
          isReply ? "border-red-600" : "border-blue-600"
        )}
      >
        <div className={cn("px-6 py-4 text-white", isReply ? "bg-red-600" : "bg-blue-600")}>
          <p className="text-2xl font-bold">
            {isReply
              ? current.title
              : current.actor_name
                ? `${current.actor_name} mentioned you`
                : "You were mentioned"}
          </p>
          {current.title && !isReply ? (
            <p className="mt-1 text-base font-medium text-blue-100">Job {current.title}</p>
          ) : null}
        </div>
        <div className="px-6 py-5">
          <p
            id="mention-popup-title"
            className="max-h-[40vh] overflow-y-auto whitespace-pre-wrap text-lg leading-relaxed text-slate-900"
          >
            {current.body?.trim() || "You were mentioned in a note."}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-slate-500">
              {queue.length > 1 ? `1 of ${queue.length}` : ""}
            </span>
            <div className="flex flex-wrap gap-3">
              {current.order_id ? (
                <button
                  type="button"
                  onClick={openJob}
                  className={cn(
                    "rounded-lg border px-4 py-2.5 text-base font-semibold",
                    isReply
                      ? "border-red-300 text-red-700 hover:bg-red-50"
                      : "border-blue-300 text-blue-700 hover:bg-blue-50"
                  )}
                >
                  Seen — open job
                </button>
              ) : null}
              <button
                type="button"
                onClick={dismiss}
                autoFocus
                className={cn(
                  "rounded-lg px-6 py-2.5 text-base font-bold text-white",
                  isReply ? "bg-red-600 hover:bg-red-700" : "bg-blue-600 hover:bg-blue-700"
                )}
              >
                Seen
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
