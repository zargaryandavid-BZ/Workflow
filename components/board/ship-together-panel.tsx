"use client";

import { useEffect, useState } from "react";
import { Link2, Loader2 } from "lucide-react";

interface CustomerOrder {
  id: string;
  title: string;
  item: string | null;
  column: string;
  linked: boolean;
  inOtherShipment: boolean;
}

/**
 * "This customer has N other open orders" — tick the ones that go in the same
 * box / on the same label (lib/ship-together.ts). Saves on each tick. Renders
 * nothing when the customer has no other open order.
 */
export function ShipTogetherPanel({
  orderId,
  onSaved,
}: {
  orderId: string;
  onSaved?: (shipTogetherId: string | null) => void;
}) {
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/orders/${orderId}/ship-together`);
        if (!res.ok) return;
        const json = (await res.json()) as { orders?: CustomerOrder[] };
        if (!cancelled) setOrders(json.orders ?? []);
      } catch {
        /* the panel is optional — stay hidden */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  async function toggle(id: string, linked: boolean) {
    const before = orders;
    const next = orders.map((o) =>
      o.id === id ? { ...o, linked, inOtherShipment: false } : o
    );
    setOrders(next);
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/ship-together`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderIds: next.filter((o) => o.linked).map((o) => o.id) }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        shipTogetherId?: string | null;
      };
      if (!res.ok) throw new Error(json.error ?? "Could not save");
      onSaved?.(json.shipTogetherId ?? null);
    } catch (err) {
      setOrders(before);
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  if (orders.length === 0) return null;
  const linkedCount = orders.filter((o) => o.linked).length;

  return (
    <section
      className={`mb-3 rounded-md border px-3 py-2 text-sm ${
        linkedCount > 0 ? "border-indigo-300 bg-indigo-50" : "border-slate-200 bg-white"
      }`}
    >
      <p className="flex flex-wrap items-center gap-1.5">
        <Link2 className={`h-4 w-4 ${linkedCount > 0 ? "text-indigo-600" : "text-slate-400"}`} />
        <span className="font-medium text-slate-800">
          This customer has {orders.length} other open {orders.length === 1 ? "order" : "orders"}
        </span>
        <span className="text-xs text-slate-500">Tick the ones that ship in the same box</span>
        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" /> : null}
      </p>
      <ul className="mt-1.5 max-h-48 space-y-0.5 overflow-y-auto">
        {orders.map((o) => (
          <li key={o.id}>
            <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-slate-50">
              <input
                type="checkbox"
                checked={o.linked}
                disabled={saving}
                onChange={(e) => void toggle(o.id, e.target.checked)}
              />
              <span className="shrink-0 font-medium text-slate-800">{o.title}</span>
              <span className="min-w-0 flex-1 truncate text-slate-500">{o.item}</span>
              {o.inOtherShipment ? (
                <span className="shrink-0 text-xs text-amber-700">in another box</span>
              ) : null}
              <span className="shrink-0 text-xs text-slate-500">{o.column}</span>
            </label>
          </li>
        ))}
      </ul>
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : null}
    </section>
  );
}
