import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getTenantContext } from "@/lib/auth";
import { logActivity } from "@/lib/automation";
import { columnStopsWorkTimer } from "@/lib/timer-stop-columns";
import {
  durationSeconds,
  isActivityType,
  type ActivityType,
  type TimeEntry,
  type TimerKind,
  timerKindFromActivity,
  localDateString,
  localDayEndExclusiveIso,
  localDayStartIso,
} from "@/lib/time-tracking";
import { skuCountFromSpecs } from "@/lib/skus";
import { isPrepressColumnName } from "@/lib/prepress-queue";
import { canControlPrepressTimer } from "@/lib/permissions";

type OrderJoin = {
  id: string;
  title: string;
  specs?: Record<string, unknown> | null;
  customer: { name: string } | { name: string }[] | null;
} | null;

type RawEntry = {
  id: string;
  tenant_id: string;
  user_id: string;
  order_id: string | null;
  order_title: string | null;
  custom_task_name: string | null;
  activity_type: string;
  started_at: string;
  ended_at: string | null;
  paused_at: string | null;
  paused_seconds: number;
  pause_reason: string | null;
  notes: string | null;
  created_at: string;
  order?: OrderJoin | OrderJoin[] | null;
};

function customerNameFromJoin(order: OrderJoin): string | null {
  if (!order?.customer) return null;
  const c = Array.isArray(order.customer) ? order.customer[0] : order.customer;
  return c?.name?.trim() || null;
}

function joinedOrder(order: OrderJoin | OrderJoin[] | undefined): OrderJoin {
  if (!order) return null;
  return Array.isArray(order) ? order[0] ?? null : order;
}

function mapEntry(
  row: RawEntry,
  nowMs = Date.now(),
  userNames?: Map<string, string>
): TimeEntry {
  const order = joinedOrder(row.order);
  const liveTitle = order?.title?.trim() || null;
  const pausedSeconds = Number(row.paused_seconds) || 0;
  const skuCount = skuCountFromSpecs(order?.specs ?? null);
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    user_id: row.user_id,
    order_id: row.order_id,
    order_title: row.order_title,
    custom_task_name: row.custom_task_name,
    activity_type: row.activity_type as ActivityType,
    timer_kind: timerKindFromActivity(row.activity_type),
    started_at: row.started_at,
    ended_at: row.ended_at,
    paused_at: row.paused_at,
    paused_seconds: pausedSeconds,
    pause_reason: row.pause_reason ?? null,
    notes: row.notes,
    created_at: row.created_at,
    duration_seconds: durationSeconds(row.started_at, row.ended_at, nowMs, {
      pausedAt: row.paused_at,
      pausedSeconds,
    }),
    job_title: liveTitle ?? row.order_title,
    job_number: liveTitle ?? row.order_title,
    customer_name: customerNameFromJoin(order),
    user_display_name: userNames?.get(row.user_id) ?? null,
    sku_count: skuCount > 0 ? skuCount : null,
  };
}

const SELECT =
  "id, tenant_id, user_id, order_id, order_title, custom_task_name, activity_type, started_at, ended_at, paused_at, paused_seconds, pause_reason, notes, created_at, order:orders(id, title, specs, customer:customers(name))";

export async function GET(request: Request) {
  const ctx = await getTenantContext();
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const running = searchParams.get("running") === "true";
  const dateParam = searchParams.get("date");
  const fromParam = searchParams.get("from");
  const toParam = searchParams.get("to");
  const startedGte = searchParams.get("started_gte");
  const startedLt = searchParams.get("started_lt");
  const jobId = searchParams.get("job_id") ?? searchParams.get("order_id");
  const userIdParam = searchParams.get("user_id");
  const timerKindParam = searchParams.get("timer_kind");

  const all = searchParams.get("all") === "true";
  const isAdmin = ctx.role === "admin";
  // Preprod owners request all=true on Active Timers; RLS only returns their
  // own rows, so this path uses the service-role client and then keeps Prepress
  // (any user) plus the owner's own designer timers — same as active-board.
  const preprodTeamRunning =
    ctx.role === "preprod_owner" && all && running;
  let filterUserId: string | null = ctx.userId;
  if (userIdParam) {
    if (!isAdmin) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    filterUserId = userIdParam;
  } else if (isAdmin && (all || Boolean(jobId))) {
    // Admins: team Active Timers / Log, or every entry on a board card.
    filterUserId = null;
  } else if (preprodTeamRunning) {
    filterUserId = null;
  }

  const supabase = preprodTeamRunning
    ? createAdminClient()
    : await createClient();
  let query = supabase
    .from("time_entries")
    .select(SELECT)
    .eq("tenant_id", ctx.tenant.id)
    .order("started_at", { ascending: false });

  if (filterUserId) {
    query = query.eq("user_id", filterUserId);
  }
  if (timerKindParam === "prepress") {
    query = query.eq("activity_type", "Prepress");
  } else if (timerKindParam === "designer") {
    query = query.neq("activity_type", "Prepress");
  }

  if (running) {
    query = query.is("ended_at", null);
  }

  if (jobId) {
    query = query.eq("order_id", jobId);
  }

  if (startedGte && startedLt) {
    // Browser-local day bounds (avoids Vercel UTC shifting the Log date).
    query = query.gte("started_at", startedGte).lt("started_at", startedLt);
  } else if (dateParam) {
    query = query
      .gte("started_at", localDayStartIso(dateParam))
      .lt("started_at", localDayEndExclusiveIso(dateParam));
  } else if (fromParam || toParam) {
    if (fromParam) {
      query = query.gte("started_at", localDayStartIso(fromParam));
    }
    if (toParam) {
      query = query.lt("started_at", localDayEndExclusiveIso(toParam));
    }
  } else if (!running && !jobId) {
    // Default: today
    const today = localDateString();
    query = query
      .gte("started_at", localDayStartIso(today))
      .lt("started_at", localDayEndExclusiveIso(today));
  }

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const nowMs = Date.now();
  let rows = (data ?? []) as unknown as RawEntry[];
  if (preprodTeamRunning) {
    rows = rows.filter(
      (row) =>
        row.activity_type === "Prepress" || row.user_id === ctx.userId
    );
  }
  const userIds = [...new Set(rows.map((r) => r.user_id))];
  const userNames = new Map<string, string>();
  if (userIds.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("id, full_name")
      .in("id", userIds);
    for (const p of (profiles ?? []) as { id: string; full_name: string | null }[]) {
      const name = p.full_name?.trim();
      if (name) userNames.set(p.id, name);
    }
  }
  const entries = rows.map((row) => mapEntry(row, nowMs, userNames));

  return NextResponse.json({ entries });
}

export async function POST(request: Request) {
  const ctx = await getTenantContext();
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    job_id?: string;
    order_id?: string;
    custom_task_name?: string;
    activity_type?: string;
    timer_kind?: TimerKind;
    notes?: string;
    /** Prepress "quick check": someone asked about a job — allowed on any column, logged as "Quick check". */
    quick_check?: boolean;
  };
  const quickCheck = body.quick_check === true;

  const orderId =
    (typeof body.order_id === "string" && body.order_id.trim()) ||
    (typeof body.job_id === "string" && body.job_id.trim()) ||
    null;
  const customTaskName =
    typeof body.custom_task_name === "string"
      ? body.custom_task_name.trim()
      : "";
  const timerKind: TimerKind =
    body.timer_kind === "prepress" ? "prepress" : "designer";

  if (!orderId && !customTaskName) {
    return NextResponse.json(
      { error: "Provide order_id (or job_id) or custom_task_name" },
      { status: 400 }
    );
  }
  if (timerKind === "prepress" && !canControlPrepressTimer(ctx.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (timerKind === "prepress" && !orderId) {
    return NextResponse.json(
      { error: "Prepress timers must be attached to a board job" },
      { status: 400 }
    );
  }

  const activityType: ActivityType =
    timerKind === "prepress"
      ? "Prepress"
      : isActivityType(body.activity_type) && body.activity_type !== "Prepress"
        ? body.activity_type
        : "Design";

  const notes = quickCheck
    ? "Quick check"
    : typeof body.notes === "string" && body.notes.trim()
      ? body.notes.trim()
      : null;

  const supabase = await createClient();

  let orderTitle: string | null = null;
  if (orderId) {
    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select("id, title, column_id")
      .eq("id", orderId)
      .eq("tenant_id", ctx.tenant.id)
      .is("removed_at", null)
      .maybeSingle();

    if (orderError) {
      return NextResponse.json({ error: orderError.message }, { status: 500 });
    }
    if (!order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    orderTitle = (order as { title: string }).title;
    const columnId = (order as { column_id?: string }).column_id;
    if (columnId && !(quickCheck && timerKind === "prepress")) {
      const { data: col } = await supabase
        .from("board_columns")
        .select("kind, name")
        .eq("id", columnId)
        .eq("tenant_id", ctx.tenant.id)
        .maybeSingle();
      if (
        timerKind === "prepress"
          ? !isPrepressColumnName((col as { name?: string } | null)?.name)
          : columnStopsWorkTimer({
              kind: (col as { kind?: string } | null)?.kind,
              name: (col as { name?: string } | null)?.name,
            })
      ) {
        return NextResponse.json(
          {
            error:
              timerKind === "prepress"
                ? "Prepress timer can only run while the job is in the Prepress column."
                : "Timer can't run while this job is on Hold, Missing Info, Customer Replied, or Waiting Approval.",
          },
          { status: 409 }
        );
      }
    }
  }

  // Auto-pause any other running Prepress timer for this user before starting a new one.
  // This is a server-side backstop — the client already does this optimistically.
  if (timerKind === "prepress") {
    const now = new Date().toISOString();
    await supabase
      .from("time_entries")
      .update({ paused_at: now })
      .eq("user_id", ctx.userId)
      .eq("activity_type", "Prepress")
      .is("ended_at", null)
      .is("paused_at", null);
  }

  const { data, error } = await supabase
    .from("time_entries")
    .insert({
      tenant_id: ctx.tenant.id,
      user_id: ctx.userId,
      order_id: orderId,
      order_title: orderTitle,
      custom_task_name: customTaskName || null,
      activity_type: activityType,
      notes,
      started_at: new Date().toISOString(),
    })
    .select(SELECT)
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json(
        { error: "A Prepress timer is already running." },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Log to the card Activity feed so the timeline shows work started.
  if (orderId) {
    await logActivity(supabase, {
      tenantId: ctx.tenant.id,
      orderId,
      actor: ctx.userId,
      action: "timer_started",
      metadata: { timer_kind: timerKind },
    }).catch(() => {});
  }

  return NextResponse.json(
    { entry: mapEntry(data as unknown as RawEntry) },
    { status: 201 }
  );
}
