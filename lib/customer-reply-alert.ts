/**
 * Loud customer-reply alerts (Hayk 2026-12-16): when a customer texts back, the
 * card turns red with their words, and the order owner must acknowledge it.
 * Pure helpers only. Sending lives in customer-reply-alert.server.ts.
 *
 * State lives in activity_log, nothing on the order is overwritten:
 *   customer_replied + metadata.alert.kind  → opens an alert
 *   texted (typed by staff) / customer_reply_handled → closes it
 *   customer_reply_escalated → Hayk was told once
 */

export type CustomerReplyKind = "call" | "stop" | "message";

export type CustomerReplyAlert = {
  at: string;
  text: string;
  kind: CustomerReplyKind;
  phone: string | null;
  escalated: boolean;
};

export type ReplyLogRow = {
  action: string;
  created_at: string;
  metadata: Record<string, unknown> | null;
};

export const REPLY_HANDLED_ACTION = "customer_reply_handled";
export const REPLY_ESCALATED_ACTION = "customer_reply_escalated";
/** "Call me" unanswered this many open hours → Hayk. */
export const CALL_ME_ESCALATE_HOURS = 2;

const STOP_RE = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|opt[\s-]?out)\s*[.!]*\s*$/i;
const THANKS_RE =
  /^\s*(?:(?:ok(?:ay)?|k|kk|thanks?(?: (?:you|u|so much|a lot))*|thank you(?: so much)?|thx|ty|got it|great|perfect|awesome|cool|sounds good|will do|received|you(?:'|’)?re welcome)[\s,.!]*)+$/i;
const NO_CALL_RE = /\b(don'?t|do not|no need to|stop|please don'?t) (call|calling)\b/i;
const CALL_RE =
  /\b(call|phone|ring) (me|us|back|asap|please|now)\b|\b(please|pls|plz|someone|somebody|anyone) (please )?call\b|\bcan (you|u|someone|somebody|anyone|i get a) (please |pls )?call\b|\b(give|get) (me|us) a (call|ring)\b|\bcall ?back\b|\b(need|want|like) (a call|to (talk|speak))\b|\b(reach out|get back) to me\b|^\s*call\s*[.!]*\s*$/i;

/** null = nothing to do (a plain "ok thanks"), so no alarm. */
export function classifyCustomerReply(body: string): CustomerReplyKind | null {
  const text = body.replace(/’/g, "'").trim();
  if (!text) return null;
  if (STOP_RE.test(text)) return "stop";
  if (!NO_CALL_RE.test(text) && CALL_RE.test(text)) return "call";
  // Letters and digits gone = only an emoji / reaction.
  if (!/[\p{L}\p{N}?]/u.test(text) || THANKS_RE.test(text)) return null;
  return "message";
}

/** The open alert for one order, or null when somebody already took care of it. */
export function openReplyAlert(rows: ReplyLogRow[]): CustomerReplyAlert | null {
  const sorted = [...rows].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );
  let open = null as CustomerReplyAlert | null;
  for (const row of sorted) {
    const meta = row.metadata ?? {};
    if (row.action === "customer_replied") {
      const kind = (meta.alert as { kind?: unknown } | undefined)?.kind;
      if (kind !== "call" && kind !== "stop" && kind !== "message") continue;
      const prev = open;
      // A later "hello?" must not downgrade or restart the clock of a "call me".
      const keepCall = prev?.kind === "call" && kind === "message";
      open = {
        at: keepCall && prev ? prev.at : row.created_at,
        text: [prev?.text, String(meta.messageBody ?? "").trim()].filter(Boolean).join("\n"),
        kind: keepCall ? "call" : kind,
        phone: typeof meta.phone === "string" ? meta.phone : (prev?.phone ?? null),
        escalated: keepCall && prev ? prev.escalated : false,
      };
    } else if (
      row.action === REPLY_HANDLED_ACTION ||
      (row.action === "texted" &&
        (meta.source === "manual_sms" || meta.source === "quick_sms"))
    ) {
      open = null;
    } else if (row.action === REPLY_ESCALATED_ACTION && open) {
      open = { ...open, escalated: true };
    }
  }
  return open;
}

const LA_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function laClock(ms: number): { day: string; hour: number } {
  const parts = Object.fromEntries(
    LA_PARTS.formatToParts(new Date(ms)).map((p) => [p.type, p.value])
  );
  return { day: parts.weekday, hour: Number(parts.hour) + Number(parts.minute) / 60 };
}

/** Shop-open hours between two instants: Mon-Sat 9:30-5:30 Pacific, 5-minute steps. */
export function shopHoursBetween(fromMs: number, toMs: number): number {
  const step = 5 * 60_000;
  // Anything older than two weeks is long past every limit we use.
  const start = Math.max(fromMs, toMs - 14 * 86_400_000);
  let open = 0;
  for (let t = start; t + step <= toMs; t += step) {
    const { day, hour } = laClock(t);
    if (day !== "Sun" && hour >= 9.5 && hour < 17.5) open += step;
  }
  return open / 3_600_000;
}

/** Staff texts go out 8am-8pm Pacific only; the pop-up and email still wait for them. */
export function staffTextAllowed(nowMs: number): boolean {
  const { hour } = laClock(nowMs);
  return hour >= 8 && hour < 20;
}

export type AlertMember = { id: string; full_name: string | null; role: string };

/**
 * Who answers this customer: the salesperson named on the order, else the
 * teammate who made the card. null = nobody (caller falls back to Hayk).
 */
export function replyOwnerId(
  order: { created_by: string | null; specs: Record<string, unknown> | null },
  members: AlertMember[]
): string | null {
  const name = String(order.specs?.request_owner_name ?? "").trim().toLowerCase();
  const staff = members.filter((m) => m.role === "admin" || m.role === "account_manager");
  if (name) {
    const full = staff.filter((m) => (m.full_name ?? "").trim().toLowerCase() === name);
    if (full.length === 1) return full[0].id;
    if (order.created_by && staff.some((m) => m.id === order.created_by)) return order.created_by;
    const first = name.split(/\s+/)[0];
    const byFirst = staff.filter(
      (m) => (m.full_name ?? "").trim().toLowerCase().split(/\s+/)[0] === first
    );
    return byFirst.length === 1 ? byFirst[0].id : null;
  }
  return order.created_by && staff.some((m) => m.id === order.created_by)
    ? order.created_by
    : null;
}

export function replyAlertHeadline(kind: CustomerReplyKind): string {
  if (kind === "call") return "CUSTOMER WANTS A CALL";
  if (kind === "stop") return "CUSTOMER SAID STOP TEXTING";
  return "CUSTOMER REPLIED";
}

export function replyStaffMessage(input: {
  kind: CustomerReplyKind;
  job: string;
  customer: string;
  phone: string | null;
  text: string;
  url: string;
  /** Set on the 2-hour follow-up to Hayk. */
  overdue?: { owner: string | null; callCheck: "none" | "unknown" };
}): { subject: string; body: string } {
  const who = `${input.customer || "Customer"} (job ${input.job})`;
  const quote = input.text.length > 300 ? `${input.text.slice(0, 299)}…` : input.text;
  const head = input.overdue
    ? `Still waiting for a call: ${who}`
    : input.kind === "call"
      ? `Please call ${who}`
      : input.kind === "stop"
        ? `${who} asked us to stop texting`
        : `${who} texted back`;
  const lines = [head, `They wrote: "${quote}"`];
  if (input.phone) lines.push(`Phone: ${input.phone}`);
  if (input.overdue) {
    lines.push(`Owner: ${input.overdue.owner || "nobody"}`);
    lines.push(
      input.overdue.callCheck === "none"
        ? "JustCall shows no call with them since that text."
        : "I could not check JustCall, so someone may have already called."
    );
  }
  lines.push(`Open the job: ${input.url}`);
  lines.push("Replies to this message do not reach the customer.");
  return { subject: head, body: lines.join("\n") };
}
