"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AtSign,
  Bell,
  CheckCheck,
  CircleCheck,
  MessageSquareText,
  PauseCircle,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  dedupedFetchRetryingStale404,
  fetchRetryingStale404,
} from "@/lib/fetch-with-auth";
import { cn } from "@/lib/utils";
import type { UserNotification } from "@/lib/user-notifications";
import type { Role } from "@/lib/types";


type TypeFilterKey = "all" | "mention" | "assigned" | "approval" | "reply" | "hold" | "note" | "other";

function typeKeyOf(type: string): Exclude<TypeFilterKey, "all"> {
  switch (type) {
    case "note_mention":
      return "mention";
    case "designer_assigned":
      return "assigned";
    case "approval_response":
      return "approval";
    case "customer_reply":
      return "reply";
    case "order_hold":
      return "hold";
    case "designer_note":
      return "note";
    default:
      return "other";
  }
}

const TYPE_META: Record<Exclude<TypeFilterKey, "all">, { label: string; icon: LucideIcon; tint: string }> = {
  mention: { label: "Mention", icon: AtSign, tint: "bg-violet-100 text-violet-700" },
  assigned: { label: "Assigned to you", icon: UserPlus, tint: "bg-sky-100 text-sky-700" },
  approval: { label: "Proof answer", icon: CircleCheck, tint: "bg-emerald-100 text-emerald-700" },
  reply: { label: "Customer reply", icon: MessageSquareText, tint: "bg-red-100 text-red-700" },
  hold: { label: "On hold / Missing info", icon: PauseCircle, tint: "bg-amber-100 text-amber-700" },
  note: { label: "Designer note", icon: MessageSquareText, tint: "bg-slate-200 text-slate-700" },
  other: { label: "Update", icon: Bell, tint: "bg-slate-200 text-slate-700" },
};

const TYPE_FILTERS: { key: TypeFilterKey; label: string }[] = [
  { key: "all", label: "All types" },
  { key: "mention", label: "Mentions" },
  { key: "assigned", label: "Assigned" },
  { key: "approval", label: "Proof answers" },
  { key: "reply", label: "Customer replies" },
  { key: "hold", label: "On hold" },
  { key: "note", label: "Designer notes" },
];

function timeAgo(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatStamp(iso: string): { time: string; date: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { time: "", date: "" };
  return {
    time: d.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }),
    date: d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    }),
  };
}

export function NotificationInbox({
  userId,
  tenantId,
  role,
}: {
  userId: string;
  tenantId: string;
  role: Role;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<UserNotification[]>([]);

  const isAdmin = role === "admin";

  const load = useCallback(async () => {
    try {
      const res = await dedupedFetchRetryingStale404("/api/user-notifications", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as { notifications?: UserNotification[] };
      if (Array.isArray(json.notifications)) setItems(json.notifications);
    } catch {
      // Non-fatal — inbox still renders empty.
    }
  }, []);

  useEffect(() => {
    void load();
    const interval = window.setInterval(() => void load(), 30_000);
    function onFocus() {
      void load();
    }
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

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

      const filter = isAdmin
        ? `tenant_id=eq.${tenantId}`
        : `user_id=eq.${userId}`;

      channel = supabase
        .channel(`user-notifications-${isAdmin ? tenantId : userId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "user_notifications",
            filter,
          },
          () => {
            void load();
          }
        )
        .subscribe();
    }

    void bind();
    return () => {
      cancelled = true;
      if (channel) supabase.removeChannel(channel);
    };
  }, [userId, tenantId, isAdmin, load]);

  // Badge = MY unread only. Admins see the team's notifications in the list,
  // but teammates' unread items no longer keep the top-right badge lit.
  const isMine = useCallback((n: UserNotification) => n.user_id === userId, [userId]);
  const unreadCount = useMemo(
    () => items.filter((n) => isMine(n) && !n.read_at).length,
    [items, isMine]
  );
  const preview = useMemo(
    () =>
      items.find((n) => isMine(n) && !n.read_at) ??
      items.find((n) => isMine(n)) ??
      items[0] ??
      null,
    [items, isMine]
  );
  const previewStamp = preview ? formatStamp(preview.created_at) : null;

  async function markUnread(id: string) {
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: null } : n)));
    await fetchRetryingStale404(`/api/user-notifications/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unread: true }),
    }).catch(() => undefined);
  }

  async function markRead(id: string) {
    setItems((prev) =>
      prev.map((n) =>
        n.id === id ? { ...n, read_at: n.read_at ?? new Date().toISOString() } : n
      )
    );
    await fetchRetryingStale404(`/api/user-notifications/${id}`, {
      method: "PATCH",
    }).catch(() => undefined);
  }

  async function markAllRead() {
    const now = new Date().toISOString();
    setItems((prev) =>
      prev.map((n) => (isMine(n) ? { ...n, read_at: n.read_at ?? now } : n))
    );
    await fetchRetryingStale404("/api/user-notifications", {
      method: "PATCH",
    }).catch(() => undefined);
  }

  function openItem(n: UserNotification) {
    if (isMine(n)) void markRead(n.id);
    setOpen(false);
    if (n.order_id) {
      router.push(`/board?order=${encodeURIComponent(n.order_id)}`);
    }
  }

  const [tab, setTab] = useState<"unread" | "all">("unread");
  const [typeFilter, setTypeFilter] = useState<TypeFilterKey>("all");
  const [scope, setScope] = useState<"mine" | "team">("mine");

  const visible = useMemo(() => {
    return items.filter((n) => {
      if (scope === "mine" && !isMine(n)) return false;
      if (tab === "unread" && (n.read_at || !isMine(n))) return false;
      if (typeFilter !== "all" && typeKeyOf(n.type) !== typeFilter) return false;
      return true;
    });
  }, [items, scope, tab, typeFilter, isMine]);

  const groups = useMemo(() => {
    const today: UserNotification[] = [];
    const yesterday: UserNotification[] = [];
    const earlier: UserNotification[] = [];
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startYesterday = startToday - 86_400_000;
    for (const n of visible) {
      const t = new Date(n.created_at).getTime();
      if (t >= startToday) today.push(n);
      else if (t >= startYesterday) yesterday.push(n);
      else earlier.push(n);
    }
    return [
      { label: "Today", rows: today },
      { label: "Yesterday", rows: yesterday },
      { label: "Earlier", rows: earlier },
    ].filter((g) => g.rows.length > 0);
  }, [visible]);

  const typeCounts = useMemo(() => {
    const out: Partial<Record<TypeFilterKey, number>> = {};
    for (const n of items) {
      if (!isMine(n) || n.read_at) continue;
      const k = typeKeyOf(n.type);
      out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  }, [items, isMine]);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex max-w-[220px] items-center gap-2 rounded-md border px-2 py-1 text-left transition-colors",
          unreadCount > 0
            ? "border-amber-200 bg-amber-50 hover:bg-amber-100"
            : "border-slate-200 bg-white hover:bg-slate-50"
        )}
        aria-label={
          unreadCount > 0
            ? `Notifications, ${unreadCount} unread`
            : "Notifications"
        }
        aria-expanded={open}
      >
        <span className="relative shrink-0">
          <Bell
            className={cn(
              "h-4 w-4",
              unreadCount > 0 ? "text-amber-700" : "text-slate-500"
            )}
          />
          {unreadCount > 0 ? (
            <span className="absolute -right-2 -top-2 min-w-[16px] rounded-full bg-red-500 px-1 text-center text-[10px] font-bold leading-4 text-white ring-2 ring-white">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          ) : null}
        </span>
        {preview && previewStamp ? (
          <span className="min-w-0">
            <span className="block truncate text-[11px] leading-tight text-slate-500">
              {timeAgo(preview.created_at)}
            </span>
            <span className="block truncate text-xs font-medium text-slate-700">
              {preview.title}
            </span>
          </span>
        ) : (
          <span className="truncate text-xs text-slate-500">No notifications</span>
        )}
      </button>
      {open ? (
        <>
          <div className="fixed inset-0 z-[60]" onClick={() => setOpen(false)} />
          <div
            className="absolute right-0 top-full z-[70] mt-1 flex max-h-[80vh] w-[min(420px,calc(100vw-16px))] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
            role="dialog"
            aria-label="Notifications"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 pb-2 pt-3">
              <p className="text-base font-semibold text-slate-900">Notifications</p>
              <div className="flex items-center gap-3">
                {isAdmin ? (
                  <div className="flex rounded-md border border-slate-200 p-0.5 text-[11px] font-medium">
                    {(["mine", "team"] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setScope(k)}
                        className={cn(
                          "rounded px-2 py-0.5",
                          scope === k ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
                        )}
                      >
                        {k === "mine" ? "Mine" : "Team"}
                      </button>
                    ))}
                  </div>
                ) : null}
                {unreadCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => void markAllRead()}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--primary)] hover:underline"
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    Mark all read
                  </button>
                ) : null}
              </div>
            </div>
            <div className="flex items-center gap-4 border-b border-slate-100 px-4 text-sm">
              {(["unread", "all"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTab(k)}
                  className={cn(
                    "-mb-px border-b-2 py-2 font-medium",
                    tab === k
                      ? "border-[var(--primary)] text-slate-900"
                      : "border-transparent text-slate-500 hover:text-slate-800"
                  )}
                >
                  {k === "unread" ? "Unread" : "All"}
                  {k === "unread" && unreadCount > 0 ? (
                    <span className="ml-1.5 rounded-full bg-red-100 px-1.5 text-[11px] font-semibold text-red-700">
                      {unreadCount}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5 border-b border-slate-100 px-4 py-2">
              {TYPE_FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setTypeFilter(f.key)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                    typeFilter === f.key
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  )}
                >
                  {f.label}
                  {f.key !== "all" && typeCounts[f.key] ? (
                    <span className={cn("rounded-full px-1", typeFilter === f.key ? "bg-white/20" : "bg-red-100 text-red-700")}>
                      {typeCounts[f.key]}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {groups.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                  <CheckCheck className="h-8 w-8 text-emerald-400" />
                  <p className="text-sm font-medium text-slate-700">
                    {tab === "unread" ? "You're all caught up" : "No notifications yet"}
                  </p>
                  {tab === "unread" ? (
                    <button
                      type="button"
                      onClick={() => setTab("all")}
                      className="text-xs font-medium text-[var(--primary)] hover:underline"
                    >
                      See all notifications
                    </button>
                  ) : null}
                </div>
              ) : (
                groups.map((g) => (
                  <section key={g.label}>
                    <p className="sticky top-0 z-[1] bg-slate-50/95 px-4 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400 backdrop-blur">
                      {g.label}
                    </p>
                    <ul>
                      {g.rows.map((n) => {
                        const unread = !n.read_at && isMine(n);
                        const meta = TYPE_META[typeKeyOf(n.type)];
                        const Icon = meta.icon;
                        return (
                          <li
                            key={n.id}
                            className={cn(
                              "group relative border-b border-slate-50",
                              unread ? "bg-sky-50/60" : ""
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => openItem(n)}
                              className="flex w-full gap-3 px-4 py-2.5 pr-24 text-left hover:bg-slate-50"
                            >
                              <span className="relative mt-0.5 h-11 w-11 shrink-0 overflow-hidden rounded-md border border-slate-200 bg-slate-100">
                                {n.thumb_url ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={n.thumb_url} alt="" className="h-full w-full object-cover" loading="lazy" />
                                ) : (
                                  <span className={cn("flex h-full w-full items-center justify-center", meta.tint)}>
                                    <Icon className="h-5 w-5" />
                                  </span>
                                )}
                                {n.thumb_url ? (
                                  <span className={cn("absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full ring-2 ring-white", meta.tint)}>
                                    <Icon className="h-2.5 w-2.5" />
                                  </span>
                                ) : null}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className={cn("block text-sm leading-snug", unread ? "font-semibold text-slate-900" : "text-slate-700")}>
                                  {n.title}
                                </span>
                                {n.body ? (
                                  <span className="mt-0.5 line-clamp-2 block text-xs text-slate-500">{n.body}</span>
                                ) : null}
                                <span className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-400">
                                  <span className="font-medium text-slate-500">{meta.label}</span>
                                  {n.actor_name ? <><span>·</span><span>{n.actor_name}</span></> : null}
                                  <span>·</span>
                                  <span title={new Date(n.created_at).toLocaleString()}>{timeAgo(n.created_at)}</span>
                                  {n.order_title ? (
                                    <span className="rounded bg-slate-100 px-1 font-mono text-[10px] text-slate-600">{n.order_title}</span>
                                  ) : null}
                                  {n.customer_name ? <span className="truncate">{n.customer_name}</span> : null}
                                  {isAdmin && !isMine(n) && n.recipient_name ? (
                                    <span className="text-slate-500">· For {n.recipient_name}</span>
                                  ) : null}
                                </span>
                              </span>
                              {unread ? (
                                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-sky-500" aria-label="Unread" />
                              ) : null}
                            </button>
                            {isMine(n) ? (
                              <button
                                type="button"
                                onClick={() => void (n.read_at ? markUnread(n.id) : markRead(n.id))}
                                className="absolute right-3 top-2 z-10 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 opacity-0 shadow-sm hover:text-slate-900 group-hover:opacity-100 focus:opacity-100"
                                title={n.read_at ? "Mark as unread" : "Mark as read"}
                              >
                                {n.read_at ? "Mark unread" : "Mark read"}
                              </button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
