"use client";

import { useState } from "react";
import { Gift, Loader2, Printer, RefreshCw } from "lucide-react";
import type { FedExRateOption, ShippingRequest } from "@/lib/types";
import { isShippingCoveredAwaitingPick } from "@/lib/shipping-covered";

function money(amount: number | null | undefined, currency?: string) {
  if (amount == null || !Number.isFinite(Number(amount))) return "—";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(Number(amount));
  } catch {
    return `$${Number(amount).toFixed(2)}`;
  }
}

/**
 * Compact "Shipping on us" switch for the card's Details tab — works at any
 * stage, before or after the shipping link is sent. Off by default.
 */
export function ShippingOnUsSwitch({
  orderId,
  covered,
  onChanged,
}: {
  orderId: string;
  covered: boolean;
  onChanged?: (covered: boolean) => void;
}) {
  const [on, setOn] = useState(covered);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle(next: boolean) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/shipping-covered`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ covered: next }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error ?? "Could not save");
      setOn(next);
      onChanged?.(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className={`mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm ${
        on ? "border-emerald-300 bg-emerald-50" : "border-slate-200 bg-white"
      }`}
    >
      <span className="flex items-center gap-1.5">
        <Gift className={`h-4 w-4 ${on ? "text-emerald-600" : "text-slate-400"}`} />
        <span className="font-medium text-slate-800">Shipping on us</span>
        <span className="text-xs text-slate-500">
          {on ? "Customer only enters their address — label on our FedEx account" : "Off — customer pays shipping as usual"}
        </span>
      </span>
      <span className="flex items-center gap-2">
        {error ? <span className="text-xs text-red-600">{error}</span> : null}
        {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" /> : null}
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Shipping on us"
          disabled={saving}
          onClick={() => void toggle(!on)}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
            on ? "bg-emerald-600" : "bg-slate-300"
          }`}
        >
          <span
            className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
              on ? "translate-x-4" : "translate-x-0.5"
            }`}
          />
        </button>
      </span>
    </div>
  );
}

function rateKey(rate: FedExRateOption) {
  return `${rate.serviceType}|${rate.deliveryDate ?? ""}`;
}

/**
 * "Shipping on us" on the card's Shipping tab (lib/shipping-covered.ts):
 * the on/off switch, and — once the customer sent their address — the FedEx
 * options for staff to pick. Picking buys the label on our FedEx account.
 */
export function ShippingCoveredPanel({
  orderId,
  shippingRequest,
  initialCovered,
  onShippingRequestUpdated,
}: {
  orderId: string;
  shippingRequest: ShippingRequest;
  initialCovered: boolean;
  onShippingRequestUpdated?: (next: ShippingRequest) => void;
}) {
  const [covered, setCovered] = useState(initialCovered);
  const [saving, setSaving] = useState(false);
  const [rates, setRates] = useState<FedExRateOption[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<"rates" | "buy" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const awaitingPick =
    covered &&
    shippingRequest.client_choice === "delivery" &&
    isShippingCoveredAwaitingPick(shippingRequest.fedex_selection);
  const answered = shippingRequest.status === "client_responded";

  async function toggle(next: boolean) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/shipping-covered`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ covered: next }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error ?? "Could not save");
      setCovered(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  async function loadRates() {
    setBusy("rates");
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/shipping-covered`);
      const json = (await res.json().catch(() => ({}))) as { rates?: FedExRateOption[]; error?: string };
      if (!res.ok) throw new Error(json.error ?? "Could not get FedEx options");
      const next = json.rates ?? [];
      setRates(next);
      setSelected(next[0] ? rateKey(next[0]) : null);
      if (next.length === 0) setError("FedEx returned no options for this address.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not get FedEx options");
    } finally {
      setBusy(null);
    }
  }

  async function buyLabel() {
    const rate = rates?.find((r) => rateKey(r) === selected);
    if (!rate) {
      setError("Pick a FedEx option.");
      return;
    }
    if (!window.confirm(`Buy a ${rate.serviceName} label for ${money(rate.totalCharge, rate.currency)} on our FedEx account?`)) {
      return;
    }
    setBusy("buy");
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/shipping-covered`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serviceType: rate.serviceType, deliveryDate: rate.deliveryDate }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; shipping_request?: ShippingRequest };
      if (json.shipping_request) onShippingRequestUpdated?.(json.shipping_request);
      if (!res.ok) throw new Error(json.error ?? "Could not buy the FedEx label");
      setRates(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not buy the FedEx label");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      className={`rounded-xl border p-4 ${covered ? "border-emerald-300 bg-emerald-50/60" : "border-slate-200 bg-white"}`}
    >
      <label className="flex cursor-pointer items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={covered}
          disabled={saving || (answered && !awaitingPick && covered)}
          onChange={(e) => void toggle(e.target.checked)}
        />
        <span>
          <span className="flex items-center gap-1.5 font-semibold text-slate-900">
            <Gift className="h-4 w-4 text-emerald-600" />
            Shipping on us (Bazaar pays)
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          </span>
          <span className="block text-xs text-slate-600">
            The customer&apos;s link only asks for their address — no rates, no payment. You pick the FedEx
            option here and the label goes on our account.
          </span>
        </span>
      </label>

      {awaitingPick ? (
        <div className="mt-3 space-y-2 rounded-lg border border-emerald-200 bg-white p-3">
          <p className="text-sm font-semibold text-emerald-900">
            Customer sent their address — pick the FedEx option
          </p>
          {rates && rates.length > 0 ? (
            <ul className="space-y-1.5">
              {rates.map((rate) => {
                const key = rateKey(rate);
                return (
                  <li key={key}>
                    <label
                      className={`flex cursor-pointer items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm ${
                        selected === key ? "border-emerald-500 bg-emerald-50" : "border-slate-200 hover:border-slate-300"
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <input type="radio" checked={selected === key} onChange={() => setSelected(key)} />
                        <span>
                          <span className="font-medium text-slate-800">{rate.serviceName}</span>
                          {rate.deliveryDate ? (
                            <span className="block text-xs text-slate-500">
                              Arrives {new Date(rate.deliveryDate).toLocaleDateString()}
                            </span>
                          ) : rate.transitDays ? (
                            <span className="block text-xs text-slate-500">{rate.transitDays}</span>
                          ) : null}
                        </span>
                      </span>
                      <span className="font-semibold text-slate-900">{money(rate.totalCharge, rate.currency)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void loadRates()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              {busy === "rates" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              {rates ? "Refresh FedEx options" : "Show FedEx options"}
            </button>
            {rates && rates.length > 0 ? (
              <button
                type="button"
                disabled={busy !== null || !selected}
                onClick={() => void buyLabel()}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy === "buy" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}
                Buy label on our account
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}
    </section>
  );
}
