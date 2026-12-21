/**
 * Pulse's public project URL + anon key (same values Pulse ships in
 * js/pulse-config.js) and the Dashboard share token, which is what grants
 * read access to Pulse's token-gated RPCs.
 */
export const PULSE_URL =
  process.env.PULSE_SUPABASE_URL?.trim() || "https://gkyupebgulpgwugsbvny.supabase.co";

export const PULSE_ANON_KEY =
  process.env.PULSE_SUPABASE_ANON_KEY?.trim() ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdreXVwZWJndWxwZ3d1Z3Nidm55Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkzNzQxNDMsImV4cCI6MjA5NDk1MDE0M30.Tr__QcnnbQs7sF4JyMn2FZ9LllgT_0-5zisS_cT7bAA";

/** PULSE_SHARE_TOKEN accepts the whole share link or just its token (…dashboard-share.html?t=XYZ). */
export function pulseShareToken(): string {
  const raw = process.env.PULSE_SHARE_TOKEN?.trim() ?? "";
  return (/[?&]t=([^&#\s]+)/.exec(raw)?.[1] ?? raw).trim();
}

/** POST a Pulse RPC with the anon key. Returns null on any failure. */
export async function callPulseRpc(
  fn: string,
  args: Record<string, unknown>,
  timeoutMs = 8000
): Promise<unknown> {
  try {
    const res = await fetch(`${PULSE_URL}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: PULSE_ANON_KEY,
        Authorization: `Bearer ${PULSE_ANON_KEY}`,
      },
      body: JSON.stringify(args),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}
