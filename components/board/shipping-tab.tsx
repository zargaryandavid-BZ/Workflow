"use client";

import { useEffect, useState } from "react";
import {
  Car,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  MapPin,
  Package,
  Printer,
  Truck,
} from "lucide-react";
import { formatDateTime } from "@/lib/utils";
import type { ShippingBox, ShippingDeliveryAddress, ShippingRequest } from "@/lib/types";
import {
  clientFedExAccountFromSelection,
  isClientFedExSelection,
  maskFedExAccountNumber,
} from "@/lib/client-fedex";
import { fedexTrackingUrl } from "@/lib/fedex-tracking";
import { isCustomerOwnLabelSelection } from "@/lib/customer-own-label";
import { isShippingCoveredAwaitingPick } from "@/lib/shipping-covered";
import { ShippingCoveredPanel } from "./shipping-covered-panel";

interface ShippingTabProps {
  shippingRequest: ShippingRequest;
  orderId: string;
  appUrl?: string;
  clientFedexAccount?: string | null;
  onStaffNotesSaved?: (notes: string | null) => void;
  onShippingRequestUpdated?: (next: ShippingRequest) => void;
  /** "Shipping on us" saved on the card (orders.specs.shipping_covered_by_bazaar). */
  shippingCovered?: boolean;
}

function formatMoney(amount: number | null | undefined, currency?: string) {
  if (amount == null || !Number.isFinite(Number(amount))) return null;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
    }).format(Number(amount));
  } catch {
    return `$${Number(amount).toFixed(2)}`;
  }
}

function formatTransit(value: string | null | undefined) {
  if (!value) return null;
  return value.replace(/_/g, " ").toLowerCase();
}

function formatBox(box: ShippingBox, index: number) {
  return `Box ${index + 1}: ${box.length}×${box.width}×${box.height} ${box.dimUnit}, ${box.weight} ${box.weightUnit}`;
}

function formatDeliveryAddress(address: ShippingDeliveryAddress) {
  const contact = [address.name?.trim(), address.phone?.trim()]
    .filter(Boolean)
    .join(" · ");
  const line1 = address.street.trim();
  const cityStateZip = [
    address.city.trim(),
    [address.state.trim(), address.zip.trim()].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(", ");
  const country =
    address.country && address.country !== "US" ? address.country.trim() : "";
  return [contact, line1, cityStateZip, country].filter(Boolean).join("\n");
}

function AddressBlock({
  address,
  label,
  copied,
  onCopy,
  tone = "slate",
}: {
  address: ShippingDeliveryAddress;
  label: string;
  copied: boolean;
  onCopy: () => void;
  tone?: "amber" | "slate" | "violet" | "orange";
}) {
  const labelClass =
    tone === "amber"
      ? "text-amber-700/70"
      : tone === "violet"
        ? "text-violet-600/80"
        : tone === "orange"
          ? "text-orange-600/80"
          : "text-slate-400";
  const buttonClass =
    tone === "amber"
      ? "text-amber-700 hover:bg-white hover:text-amber-950"
      : tone === "violet"
        ? "text-violet-700 hover:bg-white hover:text-violet-950"
        : tone === "orange"
          ? "text-orange-700 hover:bg-white hover:text-orange-950"
          : "text-slate-500 hover:bg-white hover:text-slate-800";
  const boxClass =
    tone === "amber"
      ? "bg-white/70 text-amber-950"
      : tone === "violet"
        ? "bg-violet-50 text-violet-950"
        : tone === "orange"
          ? "bg-orange-50 text-orange-950"
          : "bg-slate-50 text-slate-800";

  return (
    <div className={`rounded-md px-3 py-2 ${boxClass}`}>
      <div className="mb-0.5 flex items-center justify-between gap-2">
        <p className={`text-xs font-medium uppercase tracking-wide ${labelClass}`}>
          {label}
        </p>
        <button
          type="button"
          onClick={onCopy}
          title={copied ? "Copied" : "Copy address"}
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium transition-colors ${buttonClass}`}
        >
          <Copy className="h-3.5 w-3.5" />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p>
        {address.name?.trim() ? (
          <>
            {address.name.trim()}
            <br />
          </>
        ) : null}
        {address.phone?.trim() ? (
          <>
            {address.phone.trim()}
            <br />
          </>
        ) : null}
        {address.street}
        <br />
        {address.city}, {address.state} {address.zip}
        {address.country && address.country !== "US"
          ? `, ${address.country}`
          : null}
      </p>
    </div>
  );
}

export function ShippingTab({
  shippingRequest,
  orderId,
  appUrl,
  clientFedexAccount = null,
  onStaffNotesSaved,
  onShippingRequestUpdated,
  shippingCovered = false,
}: ShippingTabProps) {
  const [addressCopied, setAddressCopied] = useState(false);
  const [portalCopied, setPortalCopied] = useState(false);
  const [trackingCopied, setTrackingCopied] = useState(false);
  const [staffNotes, setStaffNotes] = useState(
    shippingRequest.staff_notes ?? ""
  );
  const [savingStaffNotes, setSavingStaffNotes] = useState(false);
  const [staffNotesError, setStaffNotesError] = useState<string | null>(null);
  const [staffNotesSaved, setStaffNotesSaved] = useState(false);
  const [labelBusy, setLabelBusy] = useState(false);
  const [labelError, setLabelError] = useState<string | null>(null);
  const longPortalUrl = appUrl
    ? `${appUrl.replace(/\/$/, "")}/shipping/${shippingRequest.token}`
    : null;
  const [portalUrl, setPortalUrl] = useState(longPortalUrl);

  useEffect(() => {
    setPortalUrl(longPortalUrl);
    if (!shippingRequest.token) return;
    let cancelled = false;
    fetch("/api/short-links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: `/shipping/${shippingRequest.token}` }),
    })
      .then(async (res) =>
        res.ok ? ((await res.json()) as { url?: string }) : null
      )
      .then((data) => {
        if (cancelled || !data?.url?.trim()) return;
        setPortalUrl(data.url.trim());
      })
      .catch(() => {
        /* keep long URL */
      });
    return () => {
      cancelled = true;
    };
  }, [longPortalUrl, shippingRequest.token]);

  const boxes = Array.isArray(shippingRequest.boxes)
    ? shippingRequest.boxes
    : [];
  const pending =
    shippingRequest.status === "pending" ||
    shippingRequest.status === "payment_pending";
  const isPickup = shippingRequest.client_choice === "pickup";
  const isUber = shippingRequest.client_choice === "uber";
  const isCurri =
    shippingRequest.client_choice === "curri" ||
    (shippingRequest.client_choice === "delivery" &&
      shippingRequest.fedex_selection?.provider === "curri");
  const isCourier = isUber || isCurri;
  const isClientFedex =
    shippingRequest.client_choice === "delivery" &&
    isClientFedExSelection(shippingRequest.fedex_selection);
  const isOwnLabel =
    shippingRequest.client_choice === "delivery" &&
    isCustomerOwnLabelSelection(shippingRequest.fedex_selection);
  const isDelivery =
    shippingRequest.client_choice === "delivery" && !isCurri && !isOwnLabel;
  const rate = shippingRequest.fedex_selection;
  const clientAccountOnResponse =
    clientFedExAccountFromSelection(rate) ?? clientFedexAccount ?? null;
  const address = shippingRequest.delivery_address;
  const money = formatMoney(rate?.totalCharge, rate?.currency);
  const transit = formatTransit(rate?.transitDays);

  async function copyPortalUrl() {
    if (!portalUrl) return;
    try {
      await navigator.clipboard.writeText(portalUrl);
      setPortalCopied(true);
      window.setTimeout(() => setPortalCopied(false), 1500);
    } catch {
      /* ignore */
    }
  }

  async function copyDeliveryAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(formatDeliveryAddress(address));
      setAddressCopied(true);
      window.setTimeout(() => setAddressCopied(false), 1500);
    } catch {
      /* ignore */
    }
  }

  async function saveStaffNotes() {
    setSavingStaffNotes(true);
    setStaffNotesError(null);
    setStaffNotesSaved(false);
    try {
      const res = await fetch(`/api/orders/${orderId}/shipping-request`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ staffNotes }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error ?? "Failed to save notes");
      }
      const saved =
        typeof json.staff_notes === "string" ? json.staff_notes : staffNotes.trim() || null;
      setStaffNotes(saved ?? "");
      onStaffNotesSaved?.(saved);
      setStaffNotesSaved(true);
      window.setTimeout(() => setStaffNotesSaved(false), 2000);
    } catch (err) {
      setStaffNotesError(
        err instanceof Error ? err.message : "Failed to save notes"
      );
    } finally {
      setSavingStaffNotes(false);
    }
  }

  async function createOrRetryLabel() {
    setLabelBusy(true);
    setLabelError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/shipping-label`, {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        shipping_request?: ShippingRequest;
      };
      if (json.shipping_request) {
        onShippingRequestUpdated?.(json.shipping_request);
      }
      if (!res.ok) {
        throw new Error(json.error ?? "Failed to create FedEx label");
      }
    } catch (err) {
      setLabelError(
        err instanceof Error ? err.message : "Failed to create FedEx label"
      );
    } finally {
      setLabelBusy(false);
    }
  }

  async function downloadLabel() {
    setLabelBusy(true);
    setLabelError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/shipping-label`);
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error ?? "Failed to download label");
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(cd);
      const filename = match?.[1] ?? "fedex-label.pdf";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setLabelError(
        err instanceof Error ? err.message : "Failed to download label"
      );
    } finally {
      setLabelBusy(false);
    }
  }

  async function copyTracking() {
    const tracking = shippingRequest.fedex_tracking_number;
    if (!tracking) return;
    try {
      await navigator.clipboard.writeText(tracking);
      setTrackingCopied(true);
      window.setTimeout(() => setTrackingCopied(false), 1500);
    } catch {
      /* ignore */
    }
  }

  const hasLabel =
    shippingRequest.fedex_shipment_status === "created" &&
    Boolean(shippingRequest.fedex_label_storage_path);
  const labelPending = shippingRequest.fedex_shipment_status === "pending";
  const labelFailed = shippingRequest.fedex_shipment_status === "failed";
  const trackingUrl = shippingRequest.fedex_tracking_number
    ? fedexTrackingUrl(shippingRequest.fedex_tracking_number)
    : null;

  const coveredAwaitingPick = isShippingCoveredAwaitingPick(rate);

  return (
    <div className="space-y-4 py-1">
      <ShippingCoveredPanel
        orderId={orderId}
        shippingRequest={shippingRequest}
        initialCovered={shippingCovered || coveredAwaitingPick}
        onShippingRequestUpdated={onShippingRequestUpdated}
      />

      {clientAccountOnResponse ? (
        <section className="rounded-xl border border-purple-200 bg-purple-50 p-4">
          <div className="mb-1 flex items-center gap-2">
            <Truck className="h-4 w-4 text-purple-700" />
            <h3 className="text-sm font-semibold text-purple-900">
              Client FedEx
            </h3>
          </div>
          <p className="text-sm text-purple-900">
            Ship this job on the customer&apos;s FedEx account{" "}
            <span className="font-semibold">
              {maskFedExAccountNumber(clientAccountOnResponse)}
            </span>
            . Do not bill shop FedEx.
          </p>
        </section>
      ) : null}

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex items-center gap-2">
          <Package className="h-4 w-4 text-slate-500" />
          <h3 className="text-sm font-semibold text-slate-800">
            Sent to client
          </h3>
        </div>

        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-slate-500">Sent</dt>
            <dd className="text-right text-slate-800">
              {shippingRequest.sent_at
                ? formatDateTime(shippingRequest.sent_at)
                : formatDateTime(shippingRequest.created_at)}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-slate-500">Boxes</dt>
            <dd className="text-right font-medium text-slate-800">
              {boxes.length} {boxes.length === 1 ? "box" : "boxes"}
            </dd>
          </div>
        </dl>

        {boxes.length > 0 ? (
          <ul className="mt-3 space-y-1.5 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">
            {boxes.map((box, i) => (
              <li key={i}>{formatBox(box, i)}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-slate-500">No box details saved.</p>
        )}

        {portalUrl ? (
          <div className="mt-3 flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
            <p className="min-w-0 break-all text-xs text-slate-500">
              <span className="font-medium text-slate-600">Portal:</span>{" "}
              {portalUrl}
            </p>
            <div className="flex shrink-0 items-center gap-0.5">
              <a
                href={portalUrl}
                target="_blank"
                rel="noreferrer"
                title="Open portal link"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-slate-500 transition-colors hover:bg-white hover:text-slate-800"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open
              </a>
              <button
                type="button"
                onClick={() => void copyPortalUrl()}
                title={portalCopied ? "Copied" : "Copy portal link"}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-slate-500 transition-colors hover:bg-white hover:text-slate-800"
              >
                <Copy className="h-3.5 w-3.5" />
                {portalCopied ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex items-center gap-2">
          {pending ? (
            <Clock className="h-4 w-4 text-amber-500" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          )}
          <h3 className="text-sm font-semibold text-slate-800">
            Client response
          </h3>
        </div>

        {pending ? (
          <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
            <p>
              {shippingRequest.status === "payment_pending"
                ? "Awaiting payment — client started checkout but hasn’t finished yet."
                : "Awaiting client response — they haven’t chosen a shipping option yet."}
            </p>
            {shippingRequest.status === "payment_pending" && rate ? (
              <dl className="space-y-1.5">
                <div className="flex justify-between gap-4">
                  <dt className="text-amber-700/80">Selected service</dt>
                  <dd className="text-right font-medium text-amber-950">
                    {rate.serviceName}
                  </dd>
                </div>
                {money ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-amber-700/80">Amount due</dt>
                    <dd className="font-medium text-amber-950">{money}</dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
            {shippingRequest.status === "payment_pending" && address ? (
              <AddressBlock
                address={address}
                label="Deliver to"
                copied={addressCopied}
                onCopy={() => void copyDeliveryAddress()}
                tone="amber"
              />
            ) : null}
          </div>
        ) : isPickup ? (
          <div className="space-y-2 text-sm text-slate-700">
            <p className="flex items-center gap-2 font-medium text-slate-900">
              <MapPin className="h-4 w-4 text-slate-500" />
              Self Pickup
            </p>
            {shippingRequest.responded_at ? (
              <p className="text-slate-500">
                Confirmed {formatDateTime(shippingRequest.responded_at)}
              </p>
            ) : null}
          </div>
        ) : isUber || isCurri ? (
          <div className="space-y-3 text-sm text-slate-700">
            <p className="flex items-center gap-2 font-medium text-slate-900">
              <Car
                className={`h-4 w-4 ${isCurri ? "text-orange-500" : "text-violet-500"}`}
              />
              {isCurri
                ? rate?.serviceName
                  ? `Curri · ${rate.serviceName.replace(/^Curri\s*[—–-]\s*/i, "")}`
                  : "Curri Delivery"
                : "Uber Delivery"}
            </p>
            {isCurri && money ? (
              <dl className="space-y-1.5">
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500">Rate</dt>
                  <dd className="font-medium text-slate-800">{money}</dd>
                </div>
                {rate?.quoteId ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-slate-500">Quote ID</dt>
                    <dd className="break-all text-right font-mono text-xs text-slate-700">
                      {rate.quoteId}
                    </dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
            {address ? (
              <AddressBlock
                address={address}
                label="Deliver to"
                copied={addressCopied}
                onCopy={() => void copyDeliveryAddress()}
                tone={isCurri ? "orange" : "violet"}
              />
            ) : null}
            {shippingRequest.delivery_notes ? (
              <div
                className={`rounded-lg px-3 py-2 ${
                  isCurri
                    ? "bg-orange-50 text-orange-950"
                    : "bg-violet-50 text-violet-950"
                }`}
              >
                <p
                  className={`text-xs font-medium uppercase tracking-wide ${
                    isCurri ? "text-orange-600/80" : "text-violet-600/80"
                  }`}
                >
                  Customer note
                </p>
                <p className="mt-1 whitespace-pre-wrap">
                  {shippingRequest.delivery_notes}
                </p>
              </div>
            ) : null}
            {shippingRequest.responded_at ? (
              <p className="text-slate-500">
                Confirmed {formatDateTime(shippingRequest.responded_at)}
              </p>
            ) : null}
          </div>
        ) : isOwnLabel ? (
          <div className="space-y-2 text-sm text-slate-700">
            <p className="flex items-center gap-2 font-medium text-slate-900">
              <Truck className="h-4 w-4 text-slate-500" />
              Customer sent their own shipping label
            </p>
            <p className="text-slate-600">
              Print the customer&apos;s label and stick it on the box. Do not
              buy a FedEx label. (Also saved in the order&apos;s Files.)
            </p>
            {(rate?.ownLabelFiles ?? []).length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {(rate?.ownLabelFiles ?? []).map((file) =>
                  file.assetId ? (
                    <a
                      key={file.assetId}
                      href={`/api/assets/${file.assetId}?inline=1`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {file.name}
                    </a>
                  ) : (
                    <span key={file.path || file.name} className="text-slate-800">
                      {file.name}
                    </span>
                  )
                )}
              </div>
            ) : null}
            {rate?.ownLabelNote ? (
              <p className="text-slate-600">Note: {rate.ownLabelNote}</p>
            ) : null}
            {shippingRequest.responded_at ? (
              <p className="text-slate-500">
                Confirmed {formatDateTime(shippingRequest.responded_at)}
              </p>
            ) : null}
          </div>
        ) : isDelivery ? (
          <div className="space-y-3 text-sm text-slate-700">
            <p className="flex items-center gap-2 font-medium text-slate-900">
              <Truck className="h-4 w-4 text-slate-500" />
              {isClientFedex ? "FedEx with client account" : "Shipping"}
              {rate?.serviceName ? ` · ${rate.serviceName}` : null}
            </p>
            <dl className="space-y-1.5">
              {isClientFedex ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500">FedEx account</dt>
                  <dd className="font-mono font-semibold text-slate-900">
                    {clientFedExAccountFromSelection(rate) ?? "—"}
                  </dd>
                </div>
              ) : null}
              {money ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500">Rate</dt>
                  <dd className="font-medium text-slate-800">{money}</dd>
                </div>
              ) : null}
              {shippingRequest.payment_status === "succeeded" &&
              shippingRequest.payment_amount != null ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500">Paid</dt>
                  <dd className="font-medium text-emerald-700">
                    {formatMoney(
                      shippingRequest.payment_amount / 100,
                      shippingRequest.payment_currency ?? "USD"
                    )}
                  </dd>
                </div>
              ) : null}
              {transit ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500">Transit</dt>
                  <dd className="text-slate-800">{transit}</dd>
                </div>
              ) : null}
              {rate?.deliveryDate ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500">Est. delivery</dt>
                  <dd className="text-slate-800">
                    {formatDateTime(rate.deliveryDate)}
                  </dd>
                </div>
              ) : null}
            </dl>
            {address ? (
              <AddressBlock
                address={address}
                label="Deliver to"
                copied={addressCopied}
                onCopy={() => void copyDeliveryAddress()}
              />
            ) : null}
            {shippingRequest.responded_at ? (
              <p className="text-slate-500">
                Confirmed {formatDateTime(shippingRequest.responded_at)}
              </p>
            ) : null}

            <div className="rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-3">
              <div className="mb-2 flex items-center gap-2">
                <Printer className="h-4 w-4 text-sky-600" />
                <h4 className="text-sm font-semibold text-sky-950">
                  FedEx label
                </h4>
              </div>

              {shippingRequest.fedex_tracking_number ? (
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium uppercase tracking-wide text-sky-700/80">
                      Tracking
                    </p>
                    <p className="font-mono text-sm text-sky-950">
                      {shippingRequest.fedex_tracking_number}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void copyTracking()}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-sky-700 transition-colors hover:bg-white"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      {trackingCopied ? "Copied" : "Copy"}
                    </button>
                    {trackingUrl ? (
                      <a
                        href={trackingUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-sky-700 transition-colors hover:bg-white"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Track
                      </a>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {labelPending ? (
                <p className="mb-2 flex items-center gap-1.5 text-sm text-sky-800">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Creating FedEx label…
                </p>
              ) : null}

              {(labelFailed || shippingRequest.fedex_label_error) &&
              !hasLabel ? (
                <p className="mb-2 text-sm text-red-700">
                  {shippingRequest.fedex_label_error ||
                    "Label creation failed."}
                </p>
              ) : null}

              {labelError ? (
                <p className="mb-2 text-sm text-red-700">{labelError}</p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                {hasLabel ? (
                  <button
                    type="button"
                    disabled={labelBusy}
                    onClick={() => void downloadLabel()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    {labelBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    Download FedEx label
                  </button>
                ) : coveredAwaitingPick ? (
                  <p className="text-xs text-sky-800">
                    Shipping on us — pick the FedEx option above to buy the label.
                  </p>
                ) : (
                  <button
                    type="button"
                    disabled={labelBusy || labelPending}
                    onClick={() => void createOrRetryLabel()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
                  >
                    {labelBusy || labelPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Printer className="h-3.5 w-3.5" />
                    )}
                    {labelFailed || shippingRequest.fedex_label_error
                      ? "Retry FedEx label"
                      : "Create FedEx label"}
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-500">Client responded with no choice recorded.</p>
        )}
      </section>

      {isCourier ? (
        <section
          className={`rounded-xl border p-4 ${
            isCurri
              ? "border-orange-200 bg-orange-50/40"
              : "border-violet-200 bg-violet-50/40"
          }`}
        >
          <h3
            className={`text-sm font-semibold ${
              isCurri ? "text-orange-900" : "text-violet-900"
            }`}
          >
            {isCurri ? "Curri booking notes" : "Uber booking notes"}
          </h3>
          <p
            className={`mt-1 text-xs ${
              isCurri ? "text-orange-700/80" : "text-violet-700/80"
            }`}
          >
            Internal only — add your{" "}
            {isCurri ? "Curri" : "Uber"} order reference or payment details
            after you book the delivery.
          </p>
          <textarea
            value={staffNotes}
            onChange={(e) => setStaffNotes(e.target.value)}
            rows={3}
            placeholder={
              isCurri
                ? "Curri order ID, driver notes, payment reference…"
                : "Uber order ID, driver notes, payment reference…"
            }
            className={`mt-3 w-full rounded-md border bg-white px-3 py-2 text-sm text-slate-800 ${
              isCurri ? "border-orange-200" : "border-violet-200"
            }`}
          />
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              disabled={savingStaffNotes}
              onClick={() => void saveStaffNotes()}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 ${
                isCurri
                  ? "bg-orange-600 hover:bg-orange-700"
                  : "bg-violet-600 hover:bg-violet-700"
              }`}
            >
              {savingStaffNotes ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : null}
              Save notes
            </button>
            {staffNotesSaved ? (
              <span className="text-xs text-emerald-600">Saved</span>
            ) : null}
            {staffNotesError ? (
              <span className="text-xs text-red-600">{staffNotesError}</span>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
