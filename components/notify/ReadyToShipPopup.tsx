"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Copy, Mail, MessageSquare, Package, User, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import {
  buildPickupReadyEmailBody,
  buildPickupReadySmsBody,
  buildShippingPortalSmsBody,
  customerContactFromOrder,
  customerNameFromOrder,
  pickupReadySubject,
  shippingPortalSubject,
  buildShippingPortalEmailBody,
} from "@/lib/notification-messages";
import { formatPickupCode, PICKUP_CODE_PREVIEW } from "@/lib/pickup-code";
import {
  destinationForChannel,
  resolvePreferredNotifyChannel,
  effectivePreferredChannel,
} from "@/lib/preferred-channel";
import { SaveChannelAsDefault } from "@/components/notify/customer-notify-default";
import {
  isTimeoutError,
  NOTIFICATION_SEND_TIMEOUT_MS,
  postJsonWithTimeout,
} from "@/lib/fetch-with-timeout";
import {
  applyPresetDimensions,
  CUSTOM_BOX_SIZE_VALUE,
  missingBoxFieldsMessage,
  READY_TO_SHIP_BOX_SIZE_PRESETS,
  removeBoxDraft,
  resizeBoxDrafts,
} from "@/lib/box-size-presets";
import { focusNextInputOnEnter } from "@/lib/focus-next-input";
import {
  readSenderPacking,
  senderBoxDrafts,
  senderPackingSummary,
  sharedSenderSize,
} from "@/lib/sender-packing";
import { ScanNumberKeypad } from "@/components/fulfillment/ScanNumberKeypad";
import { validateSmsRecipient } from "@/lib/sms";
import { cn } from "@/lib/utils";
import {
  PickupLocationPicker,
  useStaffPickupLocations,
} from "@/components/shipping/pickup-location-picker";
import { formatStaffPickupNotify } from "@/lib/pickup-locations";
import type {
  CustomField,
  OrderWithRelations,
  ShippingDimUnit,
  ShippingWeightUnit,
} from "@/lib/types";

type Channel = "email" | "sms" | "both" | "manual";

interface CheckResult {
  siblingCount: number;
  siblingsInColumn: number;
  siblingTitles?: string[];
  groupLabel?: string;
  notifyLabel?: string;
  partLocations?: string;
  previousNotificationDate: string | null;
  shippingCovered?: boolean;
}

interface BoxDraft {
  length: string;
  width: string;
  height: string;
  weight: string;
}

interface Props {
  order: OrderWithRelations;
  columnId: string;
  tenantName: string;
  customFields: CustomField[];
  fieldValues: Record<string, unknown>;
  smsConfigured: boolean;
  onClose: () => void;
  dismissing?: boolean;
  onSent: (toastMessage: string) => void;
  /** Tell the board to show all parts in this column right after a group move. */
  onMovedGroup?: () => void;
  /**
   * No-login floor / kiosk scan: `<scanApiBase>/ready-to-ship`. When set, the
   * popup uses those endpoints and sends only to the customer's saved contact.
   */
  apiBase?: string;
}

function emptyBox(): BoxDraft {
  return { length: "", width: "", height: "", weight: "" };
}

function isPositiveNumber(value: string): boolean {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n > 0;
}

function isBoxComplete(box: BoxDraft): boolean {
  return (
    isPositiveNumber(box.length) &&
    isPositiveNumber(box.width) &&
    isPositiveNumber(box.height) &&
    isPositiveNumber(box.weight)
  );
}

export function ReadyToShipPopup({
  order,
  columnId,
  tenantName,
  customFields,
  fieldValues,
  smsConfigured,
  onClose,
  dismissing = false,
  onSent,
  onMovedGroup,
  apiBase,
}: Props) {
  const publicMode = Boolean(apiBase);
  const contact = useMemo(
    () => customerContactFromOrder(order, fieldValues, customFields),
    [order, fieldValues, customFields]
  );
  const customerName = useMemo(
    () => customerNameFromOrder(order, fieldValues, customFields),
    [order, fieldValues, customFields]
  );
  const teamName = `${tenantName} Team`;

  const [channel, setChannel] = useState<Channel>(() =>
    resolvePreferredNotifyChannel(
      contact,
      effectivePreferredChannel(order.customer),
      smsConfigured
    )
  );
  const [to, setTo] = useState(() => {
    const initial = resolvePreferredNotifyChannel(
      contact,
      effectivePreferredChannel(order.customer),
      smsConfigured
    );
    if (initial === "manual") return "";
    // "both" keeps the email here; the phone goes in bothPhone below.
    return destinationForChannel(contact, initial === "both" ? "email" : initial);
  });
  // Second destination used only in "both" (email + SMS) mode; `to` holds the email.
  const [bothPhone, setBothPhone] = useState(() => contact.phone ?? "");
  const [subject, setSubject] = useState(() =>
    shippingPortalSubject(order.title)
  );
  const [emailMessage, setEmailMessage] = useState(() =>
    buildShippingPortalEmailBody({
      customerName,
      orderNumber: order.title,
      portalUrl: "[link added on send]",
      teamName,
    })
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [allowPartial, setAllowPartial] = useState(false);
  const [fulfillment, setFulfillment] = useState<"choose" | "pickup">("choose");
  // "Shipping on us" (lib/shipping-covered): null = untouched, keep the card's saved value.
  const [shippingCovered, setShippingCovered] = useState<boolean | null>(null);
  const {
    locations: pickupLocations,
    selectedId: pickupLocationId,
    setSelectedId: setPickupLocationId,
    selected: selectedPickup,
  } = useStaffPickupLocations(
    apiBase ? `${apiBase}/pickup-locations` : undefined,
    [order.id]
  );
  const [boxCount, setBoxCount] = useState(1);
  const [boxes, setBoxes] = useState<BoxDraft[]>([emptyBox()]);
  // Tablets/phones: numeric fields open the on-screen keypad instead of the
  // system keyboard. Mouse + keyboard (board on a computer) keeps typing.
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(pointer: coarse)");
    const update = () => setTouch(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const [keypad, setKeypad] = useState<
    | { target: "count" }
    | { target: "box"; index: number; field: keyof BoxDraft }
    | null
  >(null);
  const [keypadValue, setKeypadValue] = useState("");
  /** First key replaces the current value (like selecting it). */
  const [keypadFresh, setKeypadFresh] = useState(true);
  const [sizePreset, setSizePreset] = useState("");
  // Boxes the Sender entered on the packing slip. Ask whether the order was
  // repacked: No → reuse them (editable), Yes → enter the new boxes.
  const senderPacking = useMemo(
    () => readSenderPacking(order.specs as Record<string, unknown> | null),
    [order.specs]
  );
  const [repacked, setRepacked] = useState<boolean | null>(null);

  function answerRepacked(value: boolean) {
    setRepacked(value);
    if (value || !senderPacking) {
      setBoxes([emptyBox()]);
      setBoxCount(1);
      setSizePreset("");
      return;
    }
    const drafts = senderBoxDrafts(senderPacking);
    const shared = sharedSenderSize(senderPacking);
    setBoxes(drafts.length > 0 ? drafts : [emptyBox()]);
    setBoxCount(Math.max(1, drafts.length));
    setSizePreset(
      (READY_TO_SHIP_BOX_SIZE_PRESETS as readonly string[]).includes(shared) ? shared : ""
    );
  }
  // Units are fixed (shown inside each input) to keep the form short on phones.
  const dimUnit: ShippingDimUnit = "in";
  const weightUnit: ShippingWeightUnit = "lbs";

  const [checkResult, setCheckResult] = useState<CheckResult | null>(null);
  const [movingAll, setMovingAll] = useState(false);

  const refreshCheck = useCallback(async () => {
    try {
      const r = await fetch(
        `${apiBase ? `${apiBase}/check` : "/api/board/ready-to-ship-check"}?orderId=${encodeURIComponent(order.id)}&columnId=${encodeURIComponent(columnId)}`
      );
      const data = (await r.json()) as CheckResult;
      setCheckResult(data);
    } catch {
      /* non-critical */
    }
  }, [order.id, columnId, apiBase]);

  useEffect(() => {
    void refreshCheck();
  }, [refreshCheck]);

  // Pull every line item of this order into the Ready-to-Ship column in one
  // click, so staff don't drag each part in (and re-answer this window) one by
  // one. Quiet move — the single notification below still covers the whole
  // order.
  const bringAllParts = useCallback(async () => {
    setMovingAll(true);
    setError(null);
    try {
      const res = await fetch(
        apiBase ? `${apiBase}/move-group` : "/api/board/ready-to-ship/move-group",
        {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.id, toColumnId: columnId }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Failed to move parts");
      // Reflect the move on the board right away so the other line items jump
      // into this column instead of looking stuck where they were.
      onMovedGroup?.();
      await refreshCheck();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to move parts");
    } finally {
      setMovingAll(false);
    }
  }, [order.id, columnId, refreshCheck, apiBase, onMovedGroup]);

  const orderLabel = checkResult?.groupLabel?.trim() || order.title;
  const notifyLabel =
    checkResult?.notifyLabel?.trim() ||
    checkResult?.groupLabel?.trim() ||
    order.title;
  const boxesRequired = fulfillment === "choose";
  const pickupLocationPreview = selectedPickup
    ? formatStaffPickupNotify(selectedPickup)
    : "";
  const pickupHoursPreview = selectedPickup?.hoursNote ?? "";

  useEffect(() => {
    const label =
      checkResult?.notifyLabel?.trim() ||
      checkResult?.groupLabel?.trim() ||
      order.title;
    if (fulfillment === "pickup") {
      setSubject(pickupReadySubject(label));
      setEmailMessage(
        buildPickupReadyEmailBody({
          customerName,
          orderNumber: label,
          portalUrl: "[link added on send]",
          pickupLocation: pickupLocationPreview,
          pickupHours: pickupHoursPreview,
          pickupCode: PICKUP_CODE_PREVIEW,
          teamName,
        })
      );
    } else {
      setSubject(shippingPortalSubject(label));
      setEmailMessage(
        buildShippingPortalEmailBody({
          customerName,
          orderNumber: label,
          portalUrl: "[link added on send]",
          teamName,
        })
      );
    }
  }, [
    checkResult?.groupLabel,
    checkResult?.notifyLabel,
    customerName,
    teamName,
    fulfillment,
    order.title,
    pickupLocationPreview,
    pickupHoursPreview,
  ]);

  const notAllReady =
    checkResult !== null &&
    checkResult.siblingCount > 1 &&
    checkResult.siblingsInColumn < checkResult.siblingCount;

  const waitingForGroup = notAllReady && !allowPartial && channel !== "manual";

  const allBoxesFilled = boxes.every(isBoxComplete);
  const missingBoxesMessage = boxesRequired
    ? missingBoxFieldsMessage(boxes)
    : null;
  const pickupLocationReady =
    fulfillment !== "pickup" || Boolean(pickupLocationId);
  const canSend =
    !waitingForGroup &&
    pickupLocationReady &&
    (!boxesRequired || allBoxesFilled);

  function updateBoxCount(next: number) {
    const safe = Math.min(20, Math.max(1, Math.floor(next) || 1));
    setBoxCount(safe);
    setBoxes((prev) => resizeBoxDrafts(prev, safe, sizePreset));
  }

  function applySizePreset(label: string) {
    setSizePreset(label);
    if (!label || label === CUSTOM_BOX_SIZE_VALUE) return;
    const next = applyPresetDimensions(boxes, label);
    if (!next) return;
    setBoxes(next);
  }

  function updateBox(index: number, field: keyof BoxDraft, value: string) {
    setBoxes((prev) =>
      prev.map((box, i) => (i === index ? { ...box, [field]: value } : box))
    );
    if (
      field !== "weight" &&
      sizePreset &&
      sizePreset !== CUSTOM_BOX_SIZE_VALUE
    ) {
      setSizePreset(CUSTOM_BOX_SIZE_VALUE);
    }
  }

  const BOX_FIELDS: (keyof BoxDraft)[] = ["length", "width", "height", "weight"];

  function openKeypad(
    next: { target: "count" } | { target: "box"; index: number; field: keyof BoxDraft }
  ) {
    setKeypad(next);
    setKeypadValue(
      next.target === "count" ? String(boxCount) : boxes[next.index]?.[next.field] ?? ""
    );
    setKeypadFresh(true);
  }

  /** Done: save, then move to the next field (Length → … → Weight → next box). */
  function submitKeypad() {
    if (!keypad) return;
    if (keypad.target === "count") {
      updateBoxCount(Number(keypadValue) || 1);
      setKeypad(null);
      return;
    }
    updateBox(keypad.index, keypad.field, keypadValue);
    const fieldIndex = BOX_FIELDS.indexOf(keypad.field);
    const next =
      fieldIndex < BOX_FIELDS.length - 1
        ? { index: keypad.index, field: BOX_FIELDS[fieldIndex + 1]! }
        : keypad.index < boxes.length - 1
          ? { index: keypad.index + 1, field: BOX_FIELDS[0]! }
          : null;
    if (!next) {
      setKeypad(null);
      return;
    }
    setKeypad({ target: "box", ...next });
    setKeypadValue(boxes[next.index]?.[next.field] ?? "");
    setKeypadFresh(true);
  }

  function duplicateBox(index: number) {
    if (boxes.length >= 20) return;
    setBoxes((prev) => [
      ...prev.slice(0, index + 1),
      { ...prev[index] },
      ...prev.slice(index + 1),
    ]);
    setBoxCount(boxes.length + 1);
  }

  function removeBox(index: number) {
    if (boxes.length <= 1) return;
    setBoxes((prev) => removeBoxDraft(prev, index));
    setBoxCount(boxes.length - 1);
  }

  async function saveAndSend() {
    setError(null);

    if (waitingForGroup) {
      setError(
        "Wait until all parts are in Ready to Ship, or choose “Notify partial anyway”."
      );
      return;
    }

    if (boxesRequired && !allBoxesFilled) {
      setError(
        "Enter length, width, height, and weight for every box before sending."
      );
      return;
    }

    if (channel === "both") {
      const emailDest = to.trim();
      const phoneDest = bothPhone.trim();
      if (!emailDest && !phoneDest) {
        setError("Customer email or phone number is required.");
        return;
      }
      if (phoneDest) {
        const smsError = validateSmsRecipient(phoneDest);
        if (smsError) {
          setError(smsError);
          return;
        }
      }
    } else if (channel !== "manual") {
      const destination = to.trim();
      if (!destination) {
        setError(
          channel === "email"
            ? "Customer email is required."
            : "Customer phone number is required."
        );
        return;
      }
      if (channel === "sms") {
        const smsError = validateSmsRecipient(destination);
        if (smsError) {
          setError(smsError);
          return;
        }
      }
    }

    if (fulfillment === "pickup" && !pickupLocationId) {
      setError("Choose which location the customer should pick up from.");
      return;
    }

    setLoading(true);
    try {
      const { ok, data } = await postJsonWithTimeout<{
        error?: string;
        portalUrl?: string;
        pickupCode?: string | null;
      }>(apiBase ? `${apiBase}/send` : `/api/orders/${order.id}/actions/ready-to-ship`, {
        orderId: order.id,
        channel,
        boxes: boxesRequired ? boxes : [],
        dimUnit,
        weightUnit,
        fulfillment,
        ...(!publicMode && fulfillment === "choose" && shippingCovered !== null
          ? { shippingCovered }
          : {}),
        pickup_location_id:
          fulfillment === "pickup" ? pickupLocationId || undefined : undefined,
        subject:
          channel === "email" || channel === "both" ? subject.trim() : undefined,
        messageBody:
          channel === "email" || channel === "both" ? emailMessage : undefined,
        toEmail:
          channel === "email"
            ? to.trim() || undefined
            : channel === "both"
              ? to.trim() || undefined
              : undefined,
        toPhone:
          channel === "sms"
            ? to.trim() || undefined
            : channel === "both"
              ? bothPhone.trim() || undefined
              : undefined,
      }, NOTIFICATION_SEND_TIMEOUT_MS);

      if (!ok) {
        setError(
          data.error ??
            (channel === "sms"
              ? "SMS failed. Check Twilio config."
              : channel === "email"
                ? "Email failed. Check Gmail."
                : "Failed to save")
        );
        return;
      }

      // Staff can read the code out on a manual follow-up.
      const codeNote =
        fulfillment === "pickup" && data.pickupCode
          ? ` · Pickup code ${formatPickupCode(data.pickupCode)}`
          : "";
      const sentNote = (text: string) => onSent(`${text}${codeNote}`);

      if (channel === "manual") {
        sentNote(
          data.portalUrl
            ? fulfillment === "pickup"
              ? "Saved — pickup confirmed for manual follow-up"
              : "Saved — shipping link created for manual follow-up"
            : "Saved — manual follow-up"
        );
      } else if (channel === "email") {
        sentNote(
          fulfillment === "pickup"
            ? `Pickup-ready notice sent to ${customerName}`
            : `Notification sent to ${customerName}`
        );
      } else if (channel === "both") {
        sentNote(
          fulfillment === "pickup"
            ? `Pickup-ready notice sent to ${customerName} by email + SMS`
            : `Notification sent to ${customerName} by email + SMS`
        );
      } else {
        sentNote(
          fulfillment === "pickup"
            ? `Pickup-ready SMS sent to ${to.trim()}`
            : `SMS sent to ${to.trim()}`
        );
      }
    } catch (err) {
      setError(
        isTimeoutError(err)
          ? "Send is still running on the server. Wait before retrying — the email may already have been sent."
          : channel === "sms"
            ? "SMS failed. Check Twilio config."
            : channel === "email"
              ? "Email failed. Check Gmail."
              : "Failed to save"
      );
    } finally {
      setLoading(false);
    }
  }

  function switchChannel(next: Channel) {
    setChannel(next);
    if (next === "email") setTo(contact.email ?? "");
    else if (next === "sms") setTo(contact.phone ?? "");
    else if (next === "both") {
      setTo(contact.email ?? "");
      setBothPhone(contact.phone ?? "");
    }
    setError(null);
  }

  const isManual = channel === "manual";
  const showsEmailFields = channel === "email" || channel === "both";

  const content = (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/40 p-4">
      <div
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
        role="dialog"
        aria-labelledby="rts-popup-title"
      >
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
              <Package className="h-5 w-5" />
            </span>
            <div>
              <h2
                id="rts-popup-title"
                className="text-base font-semibold text-slate-800"
              >
                Order is ready — notify customer
              </h2>
              <p className="mt-0.5 text-sm text-slate-500">
                {orderLabel}
                {customerName !== "there" ? ` · ${customerName}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading || dismissing}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4" style={{ WebkitOverflowScrolling: "touch" }}>
          {checkResult && checkResult.siblingCount > 1 ? (
            <div
              className={cn(
                "flex items-start gap-2 rounded-md px-3 py-2.5 text-sm",
                notAllReady
                  ? "border border-amber-200 bg-amber-50 text-amber-800"
                  : "border border-emerald-200 bg-emerald-50 text-emerald-800"
              )}
            >
              {notAllReady ? (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
              ) : (
                <Package className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              )}
              <div className="space-y-1">
                <span>
                  {notAllReady
                    ? `Waiting for all parts — ${checkResult.siblingsInColumn} of ${checkResult.siblingCount} are in Ready to Ship. A partial notification lists only the parts that are in this column.`
                    : `All ${checkResult.siblingCount} parts are ready. One notification link will show all parts for the customer.`}
                </span>
                {checkResult.partLocations ? (
                  <p className="text-xs font-medium">
                    {checkResult.partLocations}
                  </p>
                ) : checkResult.siblingTitles?.length ? (
                  <p className="text-xs opacity-80">
                    {checkResult.siblingTitles.join(" · ")}
                  </p>
                ) : null}
                {notAllReady ? (
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <button
                      type="button"
                      onClick={() => void bringAllParts()}
                      disabled={movingAll}
                      className="text-xs font-semibold text-emerald-700 underline underline-offset-2 disabled:opacity-60"
                    >
                      {movingAll
                        ? "Bringing all parts…"
                        : `Bring all ${checkResult.siblingCount} parts here`}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAllowPartial(true);
                        setError(null);
                      }}
                      className="text-xs font-medium underline underline-offset-2"
                    >
                      Notify partial anyway
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          <fieldset className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <legend className="mb-1.5 text-sm font-medium text-slate-800">
              How is this order going out?
            </legend>
            <label
              className={cn(
                "flex h-full cursor-pointer items-start gap-2 rounded-lg border px-3 py-1.5 text-sm",
                fulfillment === "choose"
                  ? "border-emerald-500 bg-emerald-50"
                  : "border-slate-200 hover:border-slate-300"
              )}
            >
              <input
                type="radio"
                className="mt-0.5"
                checked={fulfillment === "choose"}
                onChange={() => setFulfillment("choose")}
              />
              <span>
                <span className="block font-medium leading-tight text-slate-800">
                  Let the customer choose
                </span>
                <span className="line-clamp-2 block text-xs leading-snug text-slate-500">
                  Sends a link to pick pickup or delivery.
                </span>
              </span>
            </label>
            <label
              className={cn(
                "flex h-full cursor-pointer items-start gap-2 rounded-lg border px-3 py-1.5 text-sm",
                fulfillment === "pickup"
                  ? "border-emerald-500 bg-emerald-50"
                  : "border-slate-200 hover:border-slate-300"
              )}
            >
              <input
                type="radio"
                className="mt-0.5"
                checked={fulfillment === "pickup"}
                onChange={() => setFulfillment("pickup")}
              />
              <span>
                <span className="block font-medium leading-tight text-slate-800">
                  Pickup — notify it&apos;s ready
                </span>
                <span className="line-clamp-2 block text-xs leading-snug text-slate-500">
                  Tells the customer it&apos;s ready for pickup.
                </span>
              </span>
            </label>
          </fieldset>

          {fulfillment === "choose" && !publicMode ? (
            <label
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm",
                (shippingCovered ?? checkResult?.shippingCovered === true)
                  ? "border-emerald-500 bg-emerald-50"
                  : "border-slate-200 hover:border-slate-300"
              )}
            >
              <input
                type="checkbox"
                className="mt-0.5"
                checked={shippingCovered ?? checkResult?.shippingCovered === true}
                onChange={(e) => setShippingCovered(e.target.checked)}
              />
              <span>
                <span className="block font-medium leading-tight text-slate-800">
                  Shipping on us (Bazaar pays)
                </span>
                <span className="block text-xs leading-snug text-slate-500">
                  Reprint, comp or remake: the customer only enters their
                  address. You pick the FedEx option on the card&apos;s
                  Shipping tab and the label goes on our account.
                </span>
              </span>
            </label>
          ) : null}

          {fulfillment === "pickup" ? (
            <PickupLocationPicker
              locations={pickupLocations}
              selectedId={pickupLocationId}
              onChange={setPickupLocationId}
            />
          ) : null}

          {boxesRequired ? (
            <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <p className="text-sm font-medium text-slate-800">
                Box sizes <span className="text-red-500">*</span>
              </p>
              <p className="text-xs text-slate-500">
                Required so the customer can choose pickup or delivery with
                rates.
              </p>
              {senderPacking ? (
                repacked === null ? (
                  <div className="rounded-md border border-blue-200 bg-blue-50 p-3">
                    <p className="text-sm font-semibold text-slate-800">
                      Was this order repacked?
                    </p>
                    <p className="mt-0.5 text-xs text-slate-600">
                      Sender packed: {senderPackingSummary(senderPacking)}
                    </p>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => answerRepacked(false)}
                        className="h-11 rounded-md bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700"
                      >
                        No, use sender&apos;s boxes
                      </button>
                      <button
                        type="button"
                        onClick={() => answerRepacked(true)}
                        className="h-11 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        Yes, new boxes
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-slate-600">
                    <span>
                      {repacked
                        ? "Repacked: enter the new box size, height and weight."
                        : "Filled from the sender's packing. Edit if anything changed."}
                    </span>
                    <button
                      type="button"
                      onClick={() => setRepacked(null)}
                      className="font-medium text-blue-600 underline"
                    >
                      Change
                    </button>
                  </p>
                )
              ) : null}
              <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-end gap-2">
                <label className="block min-w-0 text-sm text-slate-700">
                  Box size
                  <select
                    value={sizePreset}
                    onChange={(e) => applySizePreset(e.target.value)}
                    className="mt-1 block h-11 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800"
                  >
                    <option value="">Select size</option>
                    {READY_TO_SHIP_BOX_SIZE_PRESETS.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                    <option value={CUSTOM_BOX_SIZE_VALUE}>Custom…</option>
                  </select>
                </label>
                <label className="block text-sm text-slate-700">
                  Boxes
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={20}
                    value={boxCount}
                    onChange={(e) => updateBoxCount(Number(e.target.value))}
                    readOnly={touch}
                    onClick={touch ? () => openKeypad({ target: "count" }) : undefined}
                    aria-label="How many boxes"
                    className="mt-1 block h-11 w-full rounded-md border border-slate-300 bg-white px-2 text-center text-sm"
                  />
                </label>
              </div>
              <div className="space-y-3" data-enter-focus-sequence>
                {boxes.map((box, index) => (
                  <div
                    key={index}
                    className="rounded-md border border-slate-200 bg-white p-3"
                  >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-sm font-medium text-slate-800">
                      Box {index + 1}
                    </p>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => duplicateBox(index)}
                        disabled={boxes.length >= 20}
                        title={
                          boxes.length >= 20
                            ? "Maximum 20 boxes"
                            : `Duplicate Box ${index + 1}`
                        }
                        aria-label={`Duplicate Box ${index + 1}`}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-40 sm:h-8 sm:w-8"
                      >
                        <Copy className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeBox(index)}
                        disabled={boxes.length <= 1}
                        title={
                          boxes.length <= 1
                            ? "At least one box is needed"
                            : `Delete Box ${index + 1}`
                        }
                        aria-label={`Delete Box ${index + 1}`}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-md text-slate-500 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40 sm:h-8 sm:w-8"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {(
                      [
                        ["length", "Length"],
                        ["width", "Width"],
                        ["height", "Height"],
                        ["weight", "Weight"],
                      ] as const
                    ).map(([field, label]) => (
                      <label
                        key={field}
                        className="block text-xs text-slate-600"
                      >
                        {label}
                        <span className="relative mt-1 block">
                          <input
                            type="number"
                            inputMode={touch ? "none" : "decimal"}
                            min={0}
                            step="any"
                            data-enter-focus-next
                            value={box[field]}
                            readOnly={touch}
                            onClick={
                              touch
                                ? () => openKeypad({ target: "box", index, field })
                                : undefined
                            }
                            onChange={(e) =>
                              updateBox(index, field, e.target.value)
                            }
                            onKeyDown={focusNextInputOnEnter}
                            className={cn(
                              "h-11 w-full rounded-md border border-slate-300 py-1.5 pl-2 pr-9 text-sm [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
                              touch && "cursor-pointer",
                              keypad?.target === "box" &&
                                keypad.index === index &&
                                keypad.field === field &&
                                "border-blue-500 ring-2 ring-blue-200"
                            )}
                          />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-xs text-slate-400"
                          >
                            {field === "weight" ? weightUnit : dimUnit}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="rounded-md border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
              Box sizes not needed for pickup. Switch to “Let the customer
              choose” if you need delivery rates.
            </p>
          )}

          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">
              How would you like to notify the customer?
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => switchChannel("email")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                  channel === "email"
                    ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                    : "border-slate-200 text-slate-600 hover:bg-slate-50"
                )}
              >
                <Mail className="h-4 w-4" />
                Email
              </button>
              <button
                type="button"
                onClick={() => switchChannel("sms")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                  channel === "sms"
                    ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                    : "border-slate-200 text-slate-600 hover:bg-slate-50"
                )}
              >
                <MessageSquare className="h-4 w-4" />
                SMS
              </button>
              <button
                type="button"
                onClick={() => switchChannel("both")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                  channel === "both"
                    ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                    : "border-slate-200 text-slate-600 hover:bg-slate-50"
                )}
              >
                <Mail className="h-4 w-4" />
                <MessageSquare className="h-4 w-4" />
                Email + SMS
              </button>
              <button
                type="button"
                onClick={() => switchChannel("manual")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                  channel === "manual"
                    ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                    : "border-slate-200 text-slate-600 hover:bg-slate-50"
                )}
              >
                <User className="h-4 w-4" />
                Manual
              </button>
            </div>
            {!isManual && !publicMode ? (
              <SaveChannelAsDefault
                contact={contact}
                className="mt-1.5"
                customerId={order.customer?.id ?? order.customer_id}
                customerName={order.customer?.name}
                saved={order.customer?.preferred_channel}
                selected={
                  channel === "both"
                    ? ["email", "sms"]
                    : channel === "email" || channel === "sms"
                      ? [channel]
                      : []
                }
                onSaved={(pref) => {
                  if (order.customer) order.customer.preferred_channel = pref;
                }}
              />
            ) : null}
          </div>

          {isManual ? (
            <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
              {fulfillment === "pickup"
                ? "Manual follow-up marks the order as ready for pickup. No automatic SMS/email."
                : "Manual follow-up still creates the shipping link (with your box sizes) so you can send it yourself. No automatic SMS/email."}
            </p>
          ) : (
            <>
              <div>
                <Label htmlFor="rts-to">
                  {channel === "sms"
                    ? "To (phone)"
                    : channel === "both"
                      ? "Email"
                      : "To"}
                </Label>
                <Input
                  id="rts-to"
                  type={showsEmailFields ? "email" : "tel"}
                  value={to}
                  readOnly={publicMode}
                  onChange={(e) => setTo(e.target.value)}
                  placeholder={
                    showsEmailFields
                      ? "customer@example.com"
                      : "+1 555 123 4567"
                  }
                />
                {channel === "sms" && !smsConfigured ? (
                  <p className="mt-1 text-xs text-amber-700">
                    Twilio is not configured. Add Twilio credentials to
                    .env.local and restart.
                  </p>
                ) : null}
              </div>

              {channel === "both" ? (
                <div>
                  <Label htmlFor="rts-to-phone">Phone (SMS)</Label>
                  <Input
                    id="rts-to-phone"
                    type="tel"
                    value={bothPhone}
                    readOnly={publicMode}
                    onChange={(e) => setBothPhone(e.target.value)}
                    placeholder="+1 555 123 4567"
                  />
                  {!smsConfigured ? (
                    <p className="mt-1 text-xs text-amber-700">
                      Twilio is not configured. Add Twilio credentials to
                      .env.local and restart.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {showsEmailFields ? (
                <>
                  <div>
                    <Label htmlFor="rts-subject">Subject</Label>
                    <Input
                      id="rts-subject"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="rts-message">Email message</Label>
                    <Textarea
                      id="rts-message"
                      value={emailMessage}
                      onChange={(e) => setEmailMessage(e.target.value)}
                      rows={8}
                      className="mt-1 font-sans text-sm leading-relaxed"
                    />
                  </div>
                </>
              ) : (
                <div>
                  <Label>Message preview (SMS)</Label>
                  <p className="mt-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                    {fulfillment === "pickup"
                      ? buildPickupReadySmsBody({
                          customerName,
                          orderNumber: notifyLabel,
                          portalUrl: "[link added on send]",
                          pickupLocation: pickupLocationPreview,
                          pickupHours: pickupHoursPreview,
                          pickupCode: PICKUP_CODE_PREVIEW,
                        })
                      : buildShippingPortalSmsBody({
                          customerName,
                          orderNumber: notifyLabel,
                          portalUrl: "[link added on send]",
                        })}
                  </p>
                </div>
              )}
            </>
          )}

          {error ? (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-4">
          <Button variant="ghost" onClick={onClose} disabled={loading || dismissing}>
            Cancel
          </Button>
          <Button
            onClick={saveAndSend}
            disabled={loading || dismissing || !canSend}
            className={cn(
              "min-h-11 flex-1 whitespace-normal bg-emerald-600 text-white hover:bg-emerald-700 sm:flex-none",
              !loading &&
                !waitingForGroup &&
                missingBoxesMessage &&
                "border border-red-300 disabled:bg-red-50 disabled:text-red-700 disabled:opacity-100"
            )}
            title={missingBoxesMessage ?? undefined}
          >
            {loading
              ? "Saving…"
              : waitingForGroup
                ? "Waiting for all parts"
                : missingBoxesMessage
                  ? missingBoxesMessage
                  : isManual
                    ? fulfillment === "pickup"
                      ? "Save pickup"
                      : "Save with boxes"
                    : fulfillment === "pickup"
                      ? "Notify ready for pickup"
                      : "Send notification"}
          </Button>
        </div>
      </div>
      {keypad ? (
        <ScanNumberKeypad
          variant={keypad.target === "count" ? "integer" : "decimal"}
          zIndex={130}
          title={
            keypad.target === "count"
              ? "How many boxes"
              : `Box ${keypad.index + 1} · ${
                  { length: "Length", width: "Width", height: "Height", weight: "Weight" }[
                    keypad.field
                  ]
                } (${keypad.field === "weight" ? weightUnit : dimUnit})`
          }
          value={keypadValue}
          onInsert={(ch) => {
            const base = keypadFresh ? "" : keypadValue;
            setKeypadFresh(false);
            if (ch === "." && base.includes(".")) return;
            setKeypadValue(base + ch);
          }}
          onBackspace={() => {
            setKeypadFresh(false);
            setKeypadValue((prev) => (keypadFresh ? "" : prev.slice(0, -1)));
          }}
          onSubmit={submitKeypad}
          onClose={() => setKeypad(null)}
        />
      ) : null}
    </div>
  );
  return createPortal(content, document.body);
}
