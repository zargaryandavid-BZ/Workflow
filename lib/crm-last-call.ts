/**
 * Asks the CRM (which stores JustCall history) whether anyone spoke with this
 * phone number since a moment in time. Read-only. Same secret and origin as
 * notify-contacts. "unknown" whenever the CRM cannot answer, never a guess.
 */
import { crmNotifyContactsUrl } from "@/lib/crm-notify-contacts";

export type CrmCallCheck =
  | { status: "spoke"; at: string; agent: string | null; seconds: number }
  | { status: "none" }
  | { status: "unknown" };

export function parseCrmCallCheck(json: unknown): CrmCallCheck {
  if (!json || typeof json !== "object") return { status: "unknown" };
  const j = json as Record<string, unknown>;
  if (j.ok !== true) return { status: "unknown" };
  const c = j.last_call as Record<string, unknown> | null | undefined;
  if (c === null) return { status: "none" };
  if (!c || typeof c.at !== "string") return { status: "unknown" };
  return {
    status: "spoke",
    at: c.at,
    agent: typeof c.agent === "string" && c.agent.trim() ? c.agent.trim() : null,
    seconds: Number(c.seconds) || 0,
  };
}

export async function fetchCrmCallCheck(phone: string, sinceIso: string): Promise<CrmCallCheck> {
  const base = crmNotifyContactsUrl();
  const secret = process.env.CRM_FULFILL_SECRET?.trim();
  if (!base || !secret) return { status: "unknown" };
  try {
    const res = await fetch(new URL("/api/webhook/last-call", base), {
      method: "POST",
      headers: { "content-type": "application/json", "x-fulfill-secret": secret },
      body: JSON.stringify({ phone, since: sinceIso }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return { status: "unknown" };
    return parseCrmCallCheck(await res.json());
  } catch {
    return { status: "unknown" };
  }
}
