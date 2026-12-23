"use client";

import type { PreferredChannel } from "@/lib/types";
import { useMemo, useState, useEffect } from "react";
import { Mail, MessageSquare, User, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/input";
import {
  approvalSubject,
  buildApprovalEmailBody,
  buildApprovalSmsBody,
  customerContactFromOrder,
  customerNameFromOrder,
  productFromOrder,
} from "@/lib/notification-messages";
import {
  channelFromSelection,
  defaultSendChannels,
  toggleSendChannelSelection,
  resolvePreferredNotifyChannel,
  effectivePreferredChannel,
} from "@/lib/preferred-channel";
import { SaveChannelAsDefault } from "@/components/notify/customer-notify-default";
import {
  isTimeoutError,
  APPROVAL_SEND_TIMEOUT_MS,
  postJsonWithTimeout,
} from "@/lib/fetch-with-timeout";
import { formatEmailList, mergeEmailLists, parseEmailList } from "@/lib/email-list";
import { validateSmsRecipient } from "@/lib/sms";
import { cn } from "@/lib/utils";
import type { CustomField, OrderWithRelations } from "@/lib/types";
import { refreshGdriveFolderStatus } from "@/lib/use-gdrive-folder-has-files";
import { NoProductionPdfDialog } from "@/components/board/no-production-pdf-dialog";
import {
  CompanyContactsPicker,
  useCompanyContacts,
} from "@/components/notify/company-contacts";

type Mode = "notify" | "manual";

interface Props {
  order: OrderWithRelations;
  tenantName: string;
  customFields: CustomField[];
  fieldValues: Record<string, unknown>;
  smsConfigured: boolean;
  publicAppUrl: boolean;
  /** Sibling cards in a grouped drop — each gets an approval request. */
  groupOrderIds?: string[];
  onClose: () => void;
  dismissing?: boolean;
  onSent: (toastMessage: string) => void;
  /** Customer notify default saved here — lets the board update every card of this customer. */
  onCustomerChannelSaved?: (customerId: string, pref: PreferredChannel) => void;
}

export function ApprovalPopup({
  order,
  tenantName,
  customFields,
  fieldValues,
  smsConfigured,
  publicAppUrl,
  groupOrderIds = [],
  onClose,
  dismissing = false,
  onSent,
  onCustomerChannelSaved,
}: Props) {
  const contact = useMemo(
    () => customerContactFromOrder(order, fieldValues, customFields),
    [order, fieldValues, customFields]
  );
  const customerName = useMemo(
    () => customerNameFromOrder(order, fieldValues, customFields),
    [order, fieldValues, customFields]
  );
  const product = useMemo(
    () => productFromOrder(fieldValues, customFields),
    [fieldValues, customFields]
  );

  const initialResolved = resolvePreferredNotifyChannel(
    contact,
    effectivePreferredChannel(order.customer),
    smsConfigured
  );

  const [mode, setMode] = useState<Mode>(() =>
    initialResolved === "manual" ? "manual" : "notify"
  );
  const [selected, setSelected] = useState<Array<"email" | "sms">>(() =>
    initialResolved === "manual"
      ? defaultSendChannels(contact, effectivePreferredChannel(order.customer), smsConfigured)
      : defaultSendChannels(
          contact,
          effectivePreferredChannel(order.customer),
          smsConfigured
        )
  );
  const [email, setEmail] = useState(contact.email ?? "");
  // Additional approval recipients (CC): account-level (saved on the customer,
  // applied to every order) + order-level (saved on this order previously).
  const initialCc = useMemo(() => {
    const account = order.customer?.cc_emails ?? [];
    const orderLevel = order.specs?.notify_cc_emails ?? [];
    const primary = (contact.email ?? "").trim().toLowerCase();
    return mergeEmailLists(account, orderLevel).filter((e) => e !== primary);
  }, [order.customer?.cc_emails, order.specs?.notify_cc_emails, contact.email]);
  const [ccEmails, setCcEmails] = useState(() => formatEmailList(initialCc));
  const [saveCcToAccount, setSaveCcToAccount] = useState(true);
  const [phone, setPhone] = useState(contact.phone ?? "");
  const companyContacts = useCompanyContacts({
    customerId: order.customer_id,
    primary: {
      id: "primary",
      name: customerName === "there" ? (order.customer?.name ?? "Primary") : customerName,
      email: email.trim() || null,
      phone: phone.trim() || null,
    },
  });
  const [subject, setSubject] = useState(() => approvalSubject(order.title));
  const [emailMessage, setEmailMessage] = useState(() =>
    buildApprovalEmailBody({
      customerName: customerNameFromOrder(order, fieldValues, customFields),
      productType: productFromOrder(fieldValues, customFields),
      orderNumber: order.title,
      approvalLink: "[reply link added on send]",
      teamName: `${tenantName} Team`,
    })
  );
  const [staffNote, setStaffNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [driveLoaded, setDriveLoaded] = useState(false);
  const [hasFinalPdf, setHasFinalPdf] = useState(true);
  const [noPdfOpen, setNoPdfOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const status = await refreshGdriveFolderStatus(order.id);
      if (cancelled) return;
      setHasFinalPdf(status.hasFinalPdf);
      setDriveLoaded(status.loaded);
      if (status.loaded && !status.hasFinalPdf) setNoPdfOpen(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [order.id]);

  const wantEmail = mode === "notify" && selected.includes("email");
  const wantSms = mode === "notify" && selected.includes("sms");
  const isManual = mode === "manual";

  function toggleChannel(next: "email" | "sms") {
    setMode("notify");
    // Changes THIS send only; the customer default changes only through
    // "Save … as default" (was a silent fire-and-forget PATCH).
    setSelected((prev) => toggleSendChannelSelection(prev, next));
    setError(null);
  }

  function selectManual() {
    setMode("manual");
    setError(null);
  }

  // Leaving/reloading the page with this screen open used to strand the card
  // in Waiting Approval with nothing sent (16039-1 / 16039-3, 2026-12-08/09).
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  async function saveAndSend() {
    setError(null);
    if (driveLoaded && !hasFinalPdf) {
      setNoPdfOpen(true);
      setError("No PDF file in production.");
      return;
    }

    const dest = companyContacts.destinations;
    const extraCc = wantEmail ? parseEmailList(ccEmails).valid : [];

    if (isManual && !staffNote.trim()) {
      setError("Type why this approval is handled manually (e.g. \"sent proof by text from my phone\").");
      return;
    }

    if (!isManual) {
      const channel = channelFromSelection(selected);
      if (!channel) {
        setError("Select Email, SMS, or both.");
        return;
      }
      if (wantEmail && ccEmails.trim()) {
        const { invalid } = parseEmailList(ccEmails);
        if (invalid.length > 0) {
          setError(`Not a valid email: ${invalid.join(", ")}`);
          return;
        }
      }
      if (wantEmail && !dest.toEmail) {
        setError("Select a company contact with an email, or enter one above.");
        return;
      }
      if (wantSms) {
        const smsError = validateSmsRecipient(dest.toPhone ?? "");
        if (smsError) {
          setError(smsError);
          return;
        }
      }
      if (wantEmail && !emailMessage.trim()) {
        setError("Email message is required.");
        return;
      }
    }

    setLoading(true);
    try {
      const channel = isManual ? "manual" : channelFromSelection(selected);
      if (!channel) {
        setError("Select Email, SMS, or both.");
        setLoading(false);
        return;
      }

      const emailBody =
        wantEmail
          ? appendStaffNoteToEmail(emailMessage, staffNote)
          : undefined;
      const { ok, data } = await postJsonWithTimeout<{
        error?: string;
        warning?: string | null;
        queued?: boolean;
      }>(
        "/api/notifications/send",
        {
          orderId: order.id,
          type: "customer_approval",
          channel,
          staffNote: staffNote.trim() || undefined,
          subject: wantEmail ? subject.trim() : undefined,
          messageBody: wantEmail
            ? emailBody
            : wantSms
              ? buildApprovalSmsBody({
                  customerName,
                  productType: product,
                  orderNumber: order.title,
                  approvalLink: "[reply link added on send]",
                  brandName: tenantName,
                })
              : undefined,
          toEmail: wantEmail ? dest.toEmail || undefined : undefined,
          ccEmails: wantEmail
            ? mergeEmailLists(dest.ccEmails, extraCc)
            : undefined,
          extraSmsPhones: wantSms ? dest.extraSmsPhones : undefined,
          saveCcToAccount: wantEmail ? saveCcToAccount : undefined,
          toPhone: wantSms ? dest.toPhone || undefined : undefined,
          groupOrderIds:
            groupOrderIds.length > 0
              ? [...new Set([order.id, ...groupOrderIds])]
              : undefined,
        },
        APPROVAL_SEND_TIMEOUT_MS
      );
      if (!ok) {
        setError(
          data.error ??
            (wantSms && !wantEmail
              ? "SMS failed to send. Please check Twilio config."
              : wantEmail
                ? "Email failed. Check Gmail."
                : "Failed to save")
        );
        return;
      }
      if (data.warning) {
        setError(data.warning);
        return;
      }
      if (isManual) {
        onSent("Saved — manual follow-up");
      } else if (data.queued) {
        onSent(
          "Waiting to send — it goes to the customer as soon as the proof picture is ready"
        );
      } else if (channel === "both") {
        onSent(`Approval request sent via Email + SMS to ${customerName}`);
      } else if (channel === "email") {
        onSent(`Approval request sent to ${customerName}`);
      } else {
        onSent(`SMS sent to ${phone.trim()}`);
      }
    } catch (err) {
      setError(
        isTimeoutError(err)
          ? "Send is still running on the server. Wait before retrying — the email may already have been sent."
          : wantSms && !wantEmail
            ? "SMS failed to send. Please check Twilio config."
            : wantEmail
              ? "Email failed. Check Gmail."
              : "Failed to save"
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
    <NoProductionPdfDialog
      open={noPdfOpen}
      jobTitle={order.title}
      onClose={() => setNoPdfOpen(false)}
    />
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/40 p-4">
      <div
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
        role="dialog"
        aria-labelledby="approval-popup-title"
      >
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2
              id="approval-popup-title"
              className="text-base font-semibold text-slate-800"
            >
              Request customer approval
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              {groupOrderIds.length > 1
                ? `${order.title} · ${groupOrderIds.length} parts`
                : order.title}
              {customerName !== "there" ? ` · ${customerName}` : ""}
            </p>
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

        <div className="space-y-4 overflow-y-auto px-5 py-4">
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">
              How would you like to notify the customer?
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => toggleChannel("email")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                  wantEmail
                    ? "border-blue-500 bg-blue-50 text-blue-700"
                    : "border-slate-200 text-slate-600 hover:bg-slate-50"
                )}
              >
                <Mail className="h-4 w-4" />
                Email
              </button>
              <button
                type="button"
                onClick={() => toggleChannel("sms")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                  wantSms
                    ? "border-blue-500 bg-blue-50 text-blue-700"
                    : "border-slate-200 text-slate-600 hover:bg-slate-50"
                )}
              >
                <MessageSquare className="h-4 w-4" />
                SMS
              </button>
              <button
                type="button"
                onClick={selectManual}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                  isManual
                    ? "border-blue-500 bg-blue-50 text-blue-700"
                    : "border-slate-200 text-slate-600 hover:bg-slate-50"
                )}
              >
                <User className="h-4 w-4" />
                Manual
              </button>
            </div>
            {!isManual ? (
              <p className="mt-1.5 text-xs text-slate-500">
                Select Email, SMS, or both when contact details are available.
              </p>
            ) : null}
            {!isManual ? (
              <SaveChannelAsDefault
                contact={contact}
                className="mt-1.5"
                customerId={order.customer?.id ?? order.customer_id}
                customerName={order.customer?.name}
                saved={order.customer?.preferred_channel}
                selected={selected}
                onSaved={(pref) => {
                  if (order.customer) order.customer.preferred_channel = pref;
                  const cid = order.customer?.id ?? order.customer_id;
                  if (cid) onCustomerChannelSaved?.(cid, pref);
                }}
              />
            ) : null}
          </div>

          {isManual ? (
            <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
              You&apos;ve selected manual follow-up. Nothing is sent to the
              customer; the card will be tagged as Manual on the board. Type the
              reason below.
            </p>
          ) : (
            <>
              <CompanyContactsPicker
                companyName={order.customer?.company ?? order.customer?.name}
                customerId={order.customer_id}
                contacts={companyContacts}
              />

              {wantEmail ? (
                <div>
                  <Label htmlFor="approval-email">Primary email</Label>
                  <Input
                    id="approval-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="customer@example.com"
                  />
                </div>
              ) : null}

              {wantEmail ? (
                <div>
                  <Label htmlFor="approval-cc">
                    Also send to (CC){" "}
                    <span className="font-normal text-slate-400">optional</span>
                  </Label>
                  <Input
                    id="approval-cc"
                    type="text"
                    value={ccEmails}
                    onChange={(e) => setCcEmails(e.target.value)}
                    placeholder="jane@company.com, ops@company.com"
                  />
                  <p className="mt-1 text-xs text-slate-500">
                    Separate multiple addresses with commas. Everyone here also
                    gets the approval request.
                  </p>
                  <label className="mt-2 flex items-start gap-2 text-sm text-slate-600">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={saveCcToAccount}
                      onChange={(e) => setSaveCcToAccount(e.target.checked)}
                    />
                    <span>
                      Save these to {customerName || "this customer"} so every
                      future order includes them.
                    </span>
                  </label>
                </div>
              ) : null}

              {wantSms ? (
                <div>
                  <Label htmlFor="approval-phone">Phone</Label>
                  <Input
                    id="approval-phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+1 555 123 4567"
                  />
                  {!smsConfigured ? (
                    <p className="mt-1 text-xs text-amber-700">
                      Twilio is not configured. Add Twilio credentials to
                      .env.local and restart the dev server.
                    </p>
                  ) : null}
                  {smsConfigured && !publicAppUrl ? (
                    <p className="mt-1 text-xs text-slate-500">
                      Approval links use localhost and won&apos;t open on a
                      customer&apos;s phone until you set NEXT_PUBLIC_APP_URL to
                      your public domain.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {wantEmail ? (
                <>
                  <div>
                    <Label htmlFor="approval-subject">Subject</Label>
                    <Input
                      id="approval-subject"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="approval-message">Email message</Label>
                    <Textarea
                      id="approval-message"
                      value={emailMessage}
                      onChange={(e) => setEmailMessage(e.target.value)}
                      rows={12}
                      className="mt-1 font-sans text-sm leading-relaxed"
                    />
                    <p className="mt-1 text-xs text-slate-400">
                      Edit the email sent to the customer. Keep{" "}
                      <span className="font-mono">
                        [reply link added on send]
                      </span>{" "}
                      where the approval link should appear.
                    </p>
                  </div>
                </>
              ) : null}

              {wantSms ? (
                <div>
                  <Label>Message preview (SMS)</Label>
                  <p className="mt-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                    {buildApprovalSmsBody({
                      customerName,
                      productType: product,
                      orderNumber: order.title,
                      approvalLink: "[reply link added on send]",
                      brandName: tenantName,
                    })}
                  </p>
                </div>
              ) : null}
            </>
          )}

          <div>
            <Label htmlFor="approval-note">
              {isManual ? (
                <>
                  Reason for manual follow-up{" "}
                  <span className="font-normal text-red-500">(required)</span>
                </>
              ) : (
                <>
                  Note for customer{" "}
                  <span className="font-normal text-slate-400">(optional)</span>
                </>
              )}
            </Label>
            <Textarea
              id="approval-note"
              value={staffNote}
              onChange={(e) => setStaffNote(e.target.value)}
              placeholder={
                isManual
                  ? "How is the customer getting the proof? e.g. sent by text from my phone"
                  : "Anything you'd like the customer to know before approving…"
              }
              rows={3}
            />
          </div>

          {driveLoaded && !hasFinalPdf ? (
            <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-800">
              No PDF file in production. Add the print PDF to Final production
              before notifying the customer.
            </p>
          ) : null}
          {error ? (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-4">
          <Button
            variant="ghost"
            onClick={onClose}
            disabled={loading || dismissing}
          >
            Cancel — don&apos;t send
          </Button>
          <Button
            onClick={saveAndSend}
            disabled={loading || dismissing || (driveLoaded && !hasFinalPdf)}
          >
            {loading
              ? "Converting PDF to pictures…"
              : isManual
                ? "Save"
                : "Send & notify"}
          </Button>
        </div>
      </div>
    </div>
    </>
  );
}

function appendStaffNoteToEmail(body: string, note: string) {
  const trimmed = note.trim();
  if (!trimmed) return body.trim();
  return `${body.trim()}\n\nNote from our team:\n${trimmed}`;
}
