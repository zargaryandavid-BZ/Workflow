import { after } from "next/server";
import { emailBrandFromSpecs } from "@/lib/email-brand";
import { extraNotifyRecipients, fetchCrmNotifyContacts } from "@/lib/crm-notify-contacts";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isCustomerEmailConfigured,
  sendNotificationEmail,
} from "@/lib/email";
import {
  approvalSubject,
  buildApprovalEmailHtml,
  buildApprovalSmsBody,
  buildMissingInfoEmailHtml,
  buildMissingInfoSmsBody,
  buildReadyToShipEmailHtml,
  buildReadyToShipSmsBody,
  ensureReadyToShipOrderLink,
  injectApprovalLink,
  injectReplyLink,
  itemTitleFromSpecs,
  messageToEmailHtml,
  missingInfoSubject,
  readyToShipSubject,
} from "@/lib/notification-messages";
import { getMessageTemplates } from "@/lib/message-templates.server";
import { isProofGateSendTenant } from "@/lib/proof-gate";
import {
  buildHeldApprovalMetadata,
  isHeldApprovalLate,
  parseHeldApprovalSend,
  type HeldApprovalSend,
} from "@/lib/held-approval-send";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  formatOrderProductLabel,
  staffNoteBlock,
  type MessageTemplateMap,
} from "@/lib/message-templates";
import {
  formatReadyToShipNotifyLabel,
  listOrderGroupMembers,
} from "@/lib/ready-to-ship-group";
import { resolveCustomerApprovalActionUrl } from "@/lib/approval-group";
import { ensureShortCustomerUrl } from "@/lib/short-link";
import { applyOrderContactOverride, resolveCustomerFieldIds } from "@/lib/customers";
import { extraSmsPhonesExcludingPrimary } from "@/lib/customer-contacts";
import { mergeEmailLists } from "@/lib/email-list";
import { isSmsConfigured, sendSms } from "@/lib/sms";
import { insertOrderSmsMessage } from "@/lib/order-sms";
import { snapshotApprovalFiles } from "@/lib/approval-snapshot";
import { approvalSeenKey, approvalSeenMatches } from "@/lib/approval-lock";
import { buildApprovalLock, saveApprovalLock, syncApprovalChanged } from "@/lib/approval-lock-server";
import { getEnabledNotifyRule, logActivity, onApprovalResult } from "@/lib/automation";
import { customerResponseToApprovalResult } from "@/lib/notify-rule-approval-target";
import {
  toCustomerReferenceFiles,
  type CustomerReferenceFile,
} from "@/lib/customer-references";
import { normalizeSkus } from "@/lib/skus";
import {
  maybeStopPrepressTimersOnColumnLeave,
  maybeStopWorkTimersOnColumnEnter,
  stopTimersAfterCustomerNotify,
} from "@/lib/stop-order-timers";
import type {
  CustomerResponse,
  JobNotification,
  NotificationChannel,
  NotificationType,
  Order,
} from "@/lib/types";

type Client = SupabaseClient;

export const NOTIFICATION_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const TOKEN_TTL_MS = NOTIFICATION_TOKEN_TTL_MS;

async function respondCustomerUrl(
  client: Client,
  tenantId: string,
  token: string
): Promise<string> {
  return ensureShortCustomerUrl(client, tenantId, `/respond/${token}`);
}

/** Once an approval round is replaced or decided, its other open links are stale. */
export async function expireOtherApprovalRequests(
  client: Client,
  orderId: string,
  exceptNotificationId: string
) {
  const { error } = await client
    .from("job_notifications")
    .update({ status: "expired" })
    .eq("order_id", orderId)
    .eq("type", "customer_approval")
    .in("status", ["pending", "sent"])
    .neq("id", exceptNotificationId);
  if (error) throw new Error(error.message);
}

/**
 * The customer name the board card shows for this order: the "Customer Name"
 * custom field value (e.g. the broker / end-client "cecile broker"). Mirrors
 * customerNameFromOrder() (lib/notification-messages) so the greeting we send
 * matches the card. The linked customers row can be a deduped/placeholder
 * contact (e.g. an internal "Super Admin"), so it must never win over this.
 */
async function resolveCardCustomerName(
  client: Client,
  order: Order
): Promise<string | null> {
  const { nameId } = await resolveCustomerFieldIds(client, order.tenant_id);
  if (!nameId) return null;
  const { data } = await client
    .from("custom_field_values")
    .select("value")
    .eq("order_id", order.id)
    .eq("custom_field_id", nameId)
    .maybeSingle();
  const raw = (data as { value: unknown } | null)?.value;
  const name = typeof raw === "string" ? raw.trim() : "";
  return name || null;
}

async function resolveCustomerContact(
  client: Client,
  order: Order,
  toEmail?: string | null,
  toPhone?: string | null
) {
  let customerEmail: string | null = toEmail ?? null;
  let customerPhone: string | null = toPhone ?? null;
  let customerName: string | null = null;
  if (order.customer_id) {
    const { data: customer } = await client
      .from("customers")
      .select("name, email, phone")
      .eq("id", order.customer_id)
      .maybeSingle();
    const typed = customer as
      | { name: string | null; email: string | null; phone: string | null }
      | null;
    customerEmail = customerEmail ?? typed?.email ?? null;
    customerPhone = customerPhone ?? typed?.phone ?? null;
    customerName = typed?.name ?? null;
  }
  // Greet with the same name shown on the board card. The order's "Customer
  // Name" field is the real end-client/broker ("cecile broker"); the linked
  // customers row can be an internal/placeholder contact ("Super Admin"), so
  // the card name takes precedence and the customers row is only a fallback.
  const cardCustomerName = await resolveCardCustomerName(client, order);
  if (cardCustomerName) customerName = cardCustomerName;
  return { customerEmail, customerPhone, customerName };
}

async function prepareApprovalLayerPreviews(order: Order) {
  const started = Date.now();
  const { generateApprovalLayerPreviewsForOrder } =
    await import("@/lib/approval-layer-previews");

  try {
    const previews = await generateApprovalLayerPreviewsForOrder(order);
    console.info(
      `[approval-layer-previews] ${order.title} ready in ${Date.now() - started}ms (${Object.keys(previews).length} SKUs)`
    );
  } catch (err) {
    const { isApprovalProofSourceMissing } = await import(
      "@/lib/approval-layer-previews"
    );
    if (isApprovalProofSourceMissing(err)) {
      console.warn(
        `[approval-layer-previews] ${order.title} has no PDF in Final production`
      );
      return;
    }
    throw err;
  }
}

/**
 * Schedule PDF → image conversion to run AFTER the HTTP response is sent.
 * If images are already in Supabase for this Drive PDF revision, generate
 * returns immediately. Falls back to a plain promise if after()
 * is unavailable (e.g. outside a request context).
 */
function scheduleLayerPreviews(order: Order) {
  try {
    after(() => prepareApprovalLayerPreviews(order));
  } catch {
    prepareApprovalLayerPreviews(order).catch((err) =>
      console.error("[approval-layer-previews] background gen failed:", err)
    );
  }
}

/**
 * Tell the Bazaar portal about the customer approval link(s) just created.
 * Additive + opt-in: a no-op unless the card is Bazaar-portal sourced AND the
 * tenant has portal sync enabled (see lib/bazaar-portal-sync.ts). Runs AFTER
 * the response is sent (so it never slows the send) and never throws.
 */
function scheduleBazaarApprovalLinkNotify(tenantId: string, orderIds: string[]) {
  const run = async () => {
    try {
      const { notifyBazaarPortalApprovalLinks } = await import(
        "@/lib/bazaar-portal-sync"
      );
      await notifyBazaarPortalApprovalLinks({ tenantId, orderIds });
    } catch (err) {
      console.error(
        "[bazaar-portal-sync] approval link notify failed:",
        err instanceof Error ? err.message : err
      );
    }
  };
  try {
    after(run);
  } catch {
    run().catch(() => {});
  }
}

function productFromOrder(order: Order): string {
  const specs = order.specs ?? {};
  const product =
    typeof specs.Product === "string"
      ? specs.Product
      : typeof specs.product === "string"
        ? specs.product
        : null;
  return product?.trim() || "order";
}

type DeliverChannel = "email" | "sms" | "both";

async function deliverNotification(
  client: Client,
  params: {
    notification: JobNotification;
    order: Order;
    tenantName: string;
    channel: DeliverChannel;
    staffNote?: string | null;
    toEmail?: string | null;
    toPhone?: string | null;
    /** Extra approval recipients (CC) beyond the primary customer email. */
    ccEmails?: string[] | null;
    /** Extra company members to SMS (same link as the primary phone). */
    extraSmsPhones?: string[] | null;
    /** When true, persist ccEmails onto the customer for future orders. */
    saveCcToAccount?: boolean | null;
    /**
     * When true, staff explicitly confirmed toEmail/toPhone should become
     * this customer's saved primary contact (order-scoped update only — see
     * `applyOrderContactOverride`). Default false: toEmail/toPhone are used
     * for THIS send only and never touch the customer record, so typing a
     * one-off test address/number can never merge or overwrite another
     * customer's real contact info.
     */
    saveContact?: boolean | null;
    subject?: string | null;
    messageBody?: string | null;
    actorUserId?: string | null;
  }
): Promise<{ sent: boolean; error?: string; channel?: DeliverChannel }> {
  const actionUrl =
    params.notification.type === "customer_approval"
      ? await resolveCustomerApprovalActionUrl(
          client,
          params.order,
          params.notification.token
        )
      : await respondCustomerUrl(
          client,
          params.order.tenant_id,
          params.notification.token
        );
  const { customerEmail, customerPhone, customerName } =
    await resolveCustomerContact(
      client,
      params.order,
      params.toEmail,
      params.toPhone
    );

  let readyToShipOrderLabel = params.order.title;
  if (params.notification.type === "ready_to_ship") {
    const members = await listOrderGroupMembers(
      client,
      params.order.tenant_id,
      params.order
    );
    readyToShipOrderLabel = formatReadyToShipNotifyLabel(
      members,
      params.order.column_id
    );
  }

  // Each order line item is its own part/card — name it so the customer knows
  // exactly which item we need files for.
  let itemTitle = itemTitleFromSpecs(
    params.order.specs,
    productFromOrder(params.order),
    params.order.title
  );
  // One Missing Info link covers every part in the same column — say so.
  if (params.notification.type === "missing_info") {
    try {
      const members = await listOrderGroupMembers(
        client,
        params.order.tenant_id,
        params.order
      );
      const sameColumn = members.filter(
        (m) => m.column_id && m.column_id === params.order.column_id
      ).length;
      if (sameColumn > 1) itemTitle = `all ${sameColumn} items`;
    } catch (err) {
      console.error("[missing-info-group] count failed:", err);
    }
  }

  // Only touch the customer's saved contact when staff explicitly confirmed
  // it (saveContact: true). A one-off toEmail/toPhone override used only to
  // preview/test a send must never write to — let alone merge with — any
  // customer record. See applyOrderContactOverride's doc comment.
  if (params.saveContact && params.order.customer_id) {
    await applyOrderContactOverride(client, {
      tenantId: params.order.tenant_id,
      customerId: params.order.customer_id,
      email: params.toEmail,
      phone: params.toPhone,
      orderId: params.order.id,
    });
  }

  // Persist the CC list onto THIS order so re-opening the popup pre-fills it,
  // even if the send later fails. Only when the caller passed a cc list.
  const ccList = mergeEmailLists(params.ccEmails ?? []);
  if (params.ccEmails !== undefined && params.ccEmails !== null) {
    const nextSpecs = { ...(params.order.specs ?? {}), notify_cc_emails: ccList };
    const { error: specsErr } = await client
      .from("orders")
      .update({ specs: nextSpecs })
      .eq("id", params.order.id);
    if (specsErr) {
      console.error("[notification-cc] failed to save order cc list:", specsErr.message);
    } else {
      params.order = { ...params.order, specs: nextSpecs };
    }
  }

  const wantEmail =
    params.channel === "email" || params.channel === "both";
  const wantSms = params.channel === "sms" || params.channel === "both";
  const sentParts: Array<"email" | "sms"> = [];
  const errors: string[] = [];
  let sentSubject: string | null = null;
  let sentEmailBody: string | null = null;
  let sentSmsBody: string | null = null;
  let sentToEmail: string | null = null;
  let sentToPhone: string | null = null;

  let templates: MessageTemplateMap | null = null;
  try {
    templates = await getMessageTemplates(client, params.order.tenant_id);
  } catch {
    templates = null;
  }

  if (wantEmail) {
    if (!customerEmail?.trim()) {
      errors.push("Customer email is required to send.");
    } else {
      const staffNote = params.staffNote ?? params.notification.staff_note;
      let htmlBody: string | undefined;
      if (params.notification.type === "missing_info") {
        htmlBody = buildMissingInfoEmailHtml({
          customerName: customerName ?? "there",
          productType: productFromOrder(params.order),
          orderNumber: params.order.title,
          replyLink: actionUrl,
          itemTitle,
          staffNote,
          teamName: `${params.tenantName} Team`,
          templates,
        });
      } else if (params.notification.type === "customer_approval") {
        if (params.messageBody) {
          htmlBody = messageToEmailHtml(params.messageBody);
        } else {
          htmlBody = buildApprovalEmailHtml({
            customerName: customerName ?? "there",
            productType: productFromOrder(params.order),
            orderNumber: params.order.title,
            approvalLink: actionUrl,
            internalNote: staffNote,
            teamName: `${params.tenantName} Team`,
            templates,
          });
        }
      } else if (params.notification.type === "ready_to_ship") {
        if (params.messageBody) {
          htmlBody = messageToEmailHtml(
            ensureReadyToShipOrderLink(params.messageBody, actionUrl)
          );
        } else {
          htmlBody = buildReadyToShipEmailHtml({
            customerName: customerName ?? "there",
            orderNumber: readyToShipOrderLabel,
            orderTitle: itemTitle,
            orderLink: actionUrl,
            staffNote,
            teamName: `${params.tenantName} Team`,
            templates,
          });
        }
      } else if (params.messageBody) {
        htmlBody = messageToEmailHtml(
          injectReplyLink(params.messageBody, actionUrl)
        );
      }

      const productType = productFromOrder(params.order);
      const productLabel = formatOrderProductLabel(productType);
      const teamName = `${params.tenantName} Team`;
      const noteBlock = staffNoteBlock(staffNote);
      const subjectVars = {
        customer_name: customerName?.trim() || "there",
        product: productLabel,
        item_title: itemTitle,
        reply_link: actionUrl,
        approval_link: actionUrl,
        order_link: actionUrl,
        staff_note_block: noteBlock,
        team_name: teamName,
        brand: params.tenantName,
      };
      const resolvedSubject =
        params.subject ??
        (params.notification.type === "missing_info"
          ? missingInfoSubject(params.order.title, templates, subjectVars)
          : params.notification.type === "customer_approval"
            ? approvalSubject(params.order.title, templates, subjectVars)
            : params.notification.type === "ready_to_ship"
              ? readyToShipSubject(readyToShipOrderLabel, templates, subjectVars)
              : undefined);
      const textBody =
        params.notification.type === "customer_approval" && params.messageBody
          ? params.messageBody
          : params.notification.type === "ready_to_ship" && params.messageBody
            ? ensureReadyToShipOrderLink(params.messageBody, actionUrl)
            : undefined;
      // Company contacts saved in the CRM (item 17): approval emails (+ the
      // rep when "Copy rep on approvals" is on) or shipping emails.
      const crmKind =
        params.notification.type === "customer_approval"
          ? ("approval" as const)
          : params.notification.type === "ready_to_ship"
            ? ("shipping" as const)
            : null;
      const crmExtra = crmKind
        ? extraNotifyRecipients(
            await fetchCrmNotifyContacts({ email: customerEmail, phone: customerPhone }),
            crmKind,
            customerEmail
          )
        : [];
      const emailRecipients = mergeEmailLists([customerEmail], ccList, crmExtra);
      const emailResult = await sendNotificationEmail({
        to: emailRecipients.join(","),
        type: params.notification.type,
        orderTitle: params.order.title,
        orderItemTitle: itemTitle,
        tenantName: params.tenantName,
        actionUrl,
        staffNote,
        customerName,
        productType,
        brand: emailBrandFromSpecs(params.order.specs),
        subject: resolvedSubject,
        htmlBody,
        textBody,
        templates,
      });
      if (emailResult.sent) {
        sentParts.push("email");
        sentToEmail = emailRecipients.join(", ");
        sentSubject = resolvedSubject ?? null;
        sentEmailBody = textBody ?? params.messageBody ?? null;
      } else {
        errors.push(emailResult.error ?? deliveryErrorMessage("email"));
      }
    }
  }

  if (wantSms) {
    const extraPhones = extraSmsPhonesExcludingPrimary(
      params.extraSmsPhones ?? [],
      customerPhone
    );
    const smsTargets = [
      ...(customerPhone?.trim() ? [customerPhone] : []),
      ...extraPhones,
    ];
    if (smsTargets.length === 0) {
      errors.push("Customer phone number is required to send.");
    } else {
      const greeting = customerName ? `Hi ${customerName}, ` : "";
      const body =
        params.notification.type === "missing_info"
          ? buildMissingInfoSmsBody({
              customerName,
              orderNumber: params.order.title,
              replyLink: actionUrl,
              itemTitle,
              brandName: params.tenantName,
              templates,
            })
          : params.notification.type === "customer_approval"
            ? buildApprovalSmsBody({
                customerName,
                productType: productFromOrder(params.order),
                orderNumber: params.order.title,
                approvalLink: actionUrl,
                brandName: params.tenantName,
                templates,
              })
            : params.notification.type === "ready_to_ship"
              ? buildReadyToShipSmsBody({
                  customerName,
                  orderNumber: readyToShipOrderLabel,
                  orderTitle: itemTitle,
                  orderLink: actionUrl,
                  brandName: params.tenantName,
                  templates,
                })
              : params.messageBody
                ? injectReplyLink(params.messageBody, actionUrl)
                : `${greeting}we need more info for "${params.order.title}". Please respond: ${actionUrl}`;
      const sentPhones: string[] = [];
      for (const to of smsTargets) {
        const smsResult = await sendSms({ to, body });
        if (smsResult.sent) {
          const loggedPhone = smsResult.to ?? to;
          sentPhones.push(loggedPhone);
          sentSmsBody = body;
          await insertOrderSmsMessage(client, {
            tenantId: params.order.tenant_id,
            orderId: params.order.id,
            direction: "outbound",
            phone: loggedPhone,
            body,
            twilioSid: smsResult.sid ?? null,
            actorUserId: null,
          });
        } else {
          errors.push(smsResult.error ?? deliveryErrorMessage("sms"));
        }
      }
      if (sentPhones.length > 0) {
        sentParts.push("sms");
        sentToPhone = sentPhones.join(", ");
      }
    }
  }

  if (sentParts.length === 0) {
    console.info(
      `[notification-link:${params.notification.type}] ${actionUrl}`
    );
    return {
      sent: false,
      error: errors[0] ?? deliveryErrorMessage(wantEmail ? "email" : "sms"),
    };
  }

  const storedChannel: DeliverChannel =
    sentParts.includes("email") && sentParts.includes("sms")
      ? "both"
      : sentParts[0];

  const sentAt = new Date().toISOString();
  await client
    .from("job_notifications")
    .update({
      channel: storedChannel,
      status: "sent",
      // Resend reuses this row; bump created_at so Com. History shows the latest send.
      created_at: sentAt,
      ...(params.actorUserId ? { created_by: params.actorUserId } : {}),
    })
    .eq("id", params.notification.id);

  await logActivity(client, {
    tenantId: params.order.tenant_id,
    orderId: params.order.id,
    actor: params.actorUserId ?? params.notification.created_by ?? null,
    action: "customer_notified",
    metadata: {
      type: params.notification.type,
      channel: storedChannel,
      notificationId: params.notification.id,
      subject: sentSubject,
      messageBody: sentSmsBody ?? sentEmailBody,
      emailBody: sentEmailBody,
      smsBody: sentSmsBody,
      recipients: sentToEmail ? [sentToEmail] : undefined,
      phone: sentToPhone,
    },
  });

  // Save the CC list onto the customer so every future order pre-fills them.
  if (
    params.saveCcToAccount &&
    ccList.length > 0 &&
    params.order.customer_id
  ) {
    try {
      const { data: cust } = await client
        .from("customers")
        .select("cc_emails")
        .eq("id", params.order.customer_id)
        .maybeSingle();
      const existing = Array.isArray((cust as { cc_emails?: string[] } | null)?.cc_emails)
        ? ((cust as { cc_emails?: string[] }).cc_emails as string[])
        : [];
      const merged = mergeEmailLists(existing, ccList);
      if (merged.length !== existing.length) {
        const { error: accErr } = await client
          .from("customers")
          .update({ cc_emails: merged })
          .eq("id", params.order.customer_id);
        if (accErr) {
          console.error("[notification-cc] failed to save account cc list:", accErr.message);
        }
      }
    } catch (err) {
      console.error("[notification-cc] account cc save threw:", err);
    }
  }

  if (errors.length > 0) {
    return {
      sent: true,
      channel: storedChannel,
      error: errors.join(" "),
    };
  }

  return { sent: true, channel: storedChannel };
}

function deliveryErrorMessage(channel: "email" | "sms" | "both"): string {
  if (channel === "email") {
    if (!isCustomerEmailConfigured()) {
      return "Email not configured. Add Gmail API credentials to send from noreply@bazaarprinting.com.";
    }
    return "Email failed. Check Gmail API configuration.";
  }
  if (channel === "both") {
    return "Failed to send email and/or SMS. Check Gmail and Twilio config.";
  }
  if (!isSmsConfigured()) {
    return "SMS not configured. Please add Twilio credentials.";
  }
  return "SMS failed to send. Please check Twilio config.";
}

/**
 * Saves a staff note on the order. Sends email via Instantly only when an enabled
 * notify automation rule exists for the order's current column.
 */
export async function saveNotificationRequest(
  client: Client,
  params: {
    order: Order;
    tenantName: string;
    type: NotificationType;
    staffNote: string;
    columnId: string;
    createdBy?: string | null;
    toEmail?: string | null;
    /** See deliverNotification's saveContact doc — default false/omitted. */
    saveContact?: boolean | null;
  }
) {
  const note = params.staffNote.trim();
  if (!note) throw new Error("Note is required");

  if (params.toEmail && params.saveContact && params.order.customer_id) {
    await applyOrderContactOverride(client, {
      tenantId: params.order.tenant_id,
      customerId: params.order.customer_id,
      email: params.toEmail,
      orderId: params.order.id,
    });
  }

  const rule = await getEnabledNotifyRule(
    client,
    params.order.tenant_id,
    params.columnId,
    params.type
  );
  const autoSend = Boolean(rule);

  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
  if (params.type === "customer_approval") {
    scheduleLayerPreviews(params.order);
  }

  const { data: notification, error } = await client
    .from("job_notifications")
    .insert({
      tenant_id: params.order.tenant_id,
      order_id: params.order.id,
      type: params.type,
      channel: autoSend ? "email" : "none",
      token_expires_at: expiresAt,
      staff_note: note,
      status: "pending",
      created_by: params.createdBy ?? null,
    })
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  if (params.type === "customer_approval") {
    await expireOtherApprovalRequests(
      client,
      params.order.id,
      notification.id as string
    );
  }

  // Freeze the files for this approval round so the history keeps the exact
  // file the customer saw, even after the live file is later replaced.
  if (params.type === "customer_approval") {
    try {
      await snapshotApprovalFiles(client, (notification as JobNotification).id);
    } catch (err) {
      console.error("[approval-snapshot] failed:", err);
    }
  }

  let emailSent = false;
  if (autoSend) {
    const emailDelivery = await deliverNotification(client, {
      notification: notification as JobNotification,
      order: params.order,
      tenantName: params.tenantName,
      channel: "email",
      staffNote: note,
      toEmail: params.toEmail,
      actorUserId: params.createdBy,
    });
    emailSent = emailDelivery.sent;
  }

  if (!emailSent) {
    await logActivity(client, {
      tenantId: params.order.tenant_id,
      orderId: params.order.id,
      actor: params.createdBy ?? null,
      action: "missing_info_saved",
      metadata: {
        type: params.type,
        notificationId: notification.id,
      },
    });
  }

  const actionUrl =
    params.type === "customer_approval"
      ? await resolveCustomerApprovalActionUrl(
          client,
          params.order,
          (notification as JobNotification).token
        )
      : await respondCustomerUrl(
          client,
          params.order.tenant_id,
          notification.token as string
        );

  return {
    notification: notification as JobNotification,
    emailSent,
    actionUrl,
  };
}

/** Manually send an existing saved notification (from the Missing Info tab). */
export async function dispatchNotification(
  client: Client,
  params: {
    notification: JobNotification;
    order: Order;
    tenantName: string;
    channel: DeliverChannel;
    toEmail?: string | null;
    toPhone?: string | null;
    ccEmails?: string[] | null;
    extraSmsPhones?: string[] | null;
    saveCcToAccount?: boolean | null;
    /** See deliverNotification's saveContact doc — default false/omitted. */
    saveContact?: boolean | null;
    subject?: string | null;
    messageBody?: string | null;
    actorUserId?: string | null;
  }
) {
  if (params.notification.type === "customer_approval") {
    scheduleLayerPreviews(params.order);
  }
  const delivery = await deliverNotification(client, params);
  if (!delivery.sent) {
    throw new Error(delivery.error ?? deliveryErrorMessage(params.channel));
  }
  const actionUrl =
    params.notification.type === "customer_approval"
      ? await resolveCustomerApprovalActionUrl(
          client,
          params.order,
          params.notification.token
        )
      : await respondCustomerUrl(
          client,
          params.order.tenant_id,
          params.notification.token
        );
  if (
    params.notification.type === "customer_approval" ||
    params.notification.type === "missing_info"
  ) {
    await stopTimersAfterCustomerNotify({
      tenantId: params.order.tenant_id,
      orderIds: [params.order.id],
    });
  }
  if (params.notification.type === "customer_approval") {
    scheduleBazaarApprovalLinkNotify(params.order.tenant_id, [params.order.id]);
  }
  return {
    actionUrl,
    warning: delivery.error ?? null,
  };
}

/**
 * Creates a customer notification for an order and dispatches it over the
 * chosen channel. `channel: "none"` records the request without sending (the
 * staff member chose to skip / notify manually).
 */
/** Tell the sender when a held approval has not gone out after this long. */
const HELD_APPROVAL_ALERT_MS = 10 * 60 * 1000;

/**
 * What staff typed in the send screen for a held approval. The notification row
 * has no place for it, so createNotification keeps it on the approval_queued
 * activity entry. Without it a held send only knew the saved customer contact:
 * cards with no linked customer never sent (16037-1 / 16099-1, 2026-12-17).
 */
async function loadHeldApprovalSend(
  admin: Client,
  row: { id: string; order_id: string }
): Promise<HeldApprovalSend | null> {
  const { data, error } = await admin
    .from("activity_log")
    .select("metadata")
    .eq("action", "approval_queued")
    .contains("metadata", { notificationIds: [row.id] })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    // Never guess: sending without the typed contact could reach the wrong
    // person. Skip this run; the next one tries again.
    throw new Error(`held send details: ${error.message}`);
  }
  return parseHeldApprovalSend(
    (data as { metadata?: unknown } | null)?.metadata,
    row.id
  );
}

/** One pop-up per held approval; the activity entry is the "already told" mark. */
async function alertHeldApproval(
  admin: Client,
  row: JobNotification,
  order: Order,
  reason: string | null
): Promise<void> {
  const { data: already, error } = await admin
    .from("activity_log")
    .select("id")
    .eq("order_id", row.order_id)
    .eq("action", "approval_send_delayed")
    .contains("metadata", { notificationId: row.id })
    .limit(1);
  if (error || (already ?? []).length > 0) return;
  const { notifyApprovalNotSent } = await import("@/lib/user-notifications");
  const told = await notifyApprovalNotSent({
    client: admin,
    tenantId: row.tenant_id,
    orderId: order.id,
    orderTitle: order.title,
    senderId: row.created_by,
    ownerId: order.created_by ?? null,
    reason,
  });
  if (!told) return;
  await logActivity(admin, {
    tenantId: row.tenant_id,
    orderId: order.id,
    actor: null,
    action: "approval_send_delayed",
    metadata: { notificationId: row.id, reason },
  });
}

/**
 * Beta gated-send: deliver approval links that were held back until the proof
 * was ready. Finds pending customer_approval notifications for tenants opted
 * into PROOF_GATE_SEND_TENANTS whose light proof now exists, and sends them.
 * Called from the approval-previews cron after previews are built.
 */
export async function deliverQueuedApprovalsWhenReady(
  tenantId?: string
): Promise<{ delivered: number; checked: number }> {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  let q = admin
    .from("job_notifications")
    .select("*")
    .eq("type", "customer_approval")
    .eq("status", "pending")
    .in("channel", ["email", "sms", "both"])
    .or(`token_expires_at.is.null,token_expires_at.gt.${nowIso}`);
  if (tenantId) q = q.eq("tenant_id", tenantId);
  const { data: rows, error } = await q;
  if (error) throw new Error(error.message);

  const { isStoredProofFresh } = await import(
    "@/lib/approval-layer-previews"
  );

  let delivered = 0;
  let checked = 0;
  for (const row of rows ?? []) {
    const tId = row.tenant_id as string;
    if (!isProofGateSendTenant(tId)) continue;
    checked += 1;
    const { data: order } = await admin
      .from("orders")
      .select("*")
      .eq("id", row.order_id as string)
      .eq("tenant_id", tId)
      .maybeSingle();
    if (!order) continue;

    const note = row as unknown as JobNotification;
    const alertIfLate = async (reason: string | null) => {
      if (!isHeldApprovalLate(note.created_at, HELD_APPROVAL_ALERT_MS)) return;
      try {
        await alertHeldApproval(admin, note, order as Order, reason);
      } catch (alertErr) {
        console.error(
          "[proof-gate] held approval alert failed:",
          alertErr instanceof Error ? alertErr.message : alertErr
        );
      }
    };

    // Only send once the light proof exists AND matches the current Final file.
    if (!(await isStoredProofFresh(order as Order))) {
      // Say why when the order's Drive folder is in the Trash (16231-2,
      // 2026-12-29: proofs uploaded into a trashed folder, nobody knew).
      let reason: string | null = null;
      if (isHeldApprovalLate(note.created_at, HELD_APPROVAL_ALERT_MS)) {
        const { loadOrderTrashedDriveFolder } = await import(
          "@/lib/drive-trashed-folder.server"
        );
        const { trashedFolderMessage } = await import(
          "@/lib/drive-trashed-folder"
        );
        const trashed = await loadOrderTrashedDriveFolder(admin, order as Order);
        if (trashed) {
          reason = trashedFolderMessage(trashed, (iso) =>
            new Date(iso).toLocaleString("en-US", {
              timeZone: "America/Los_Angeles",
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })
          );
        }
      }
      await alertIfLate(reason);
      continue;
    }

    const { data: tenant } = await admin
      .from("tenants")
      .select("name")
      .eq("id", tId)
      .maybeSingle();

    try {
      const held = await loadHeldApprovalSend(admin, note);
      let messageBody: string | null = null;
      if (held?.messageBody) {
        const link = await resolveCustomerApprovalActionUrl(
          admin,
          order as Order,
          note.token
        );
        messageBody = injectApprovalLink(held.messageBody, link);
      }
      const delivery = await deliverNotification(admin, {
        notification: note,
        order: order as Order,
        tenantName: (tenant?.name as string) ?? "",
        channel: row.channel as "email" | "sms" | "both",
        staffNote: (row.staff_note as string | null) ?? null,
        toEmail: held?.toEmail,
        toPhone: held?.toPhone,
        ccEmails: held?.ccEmails,
        extraSmsPhones: held?.extraSmsPhones,
        saveCcToAccount: held?.saveCcToAccount,
        saveContact: held?.saveContact,
        subject: held?.subject,
        messageBody,
        actorUserId: (row.created_by as string | null) ?? null,
      });
      if (!delivery.sent) {
        console.error("[proof-gate] held approval not sent:", delivery.error);
        await alertIfLate(delivery.error ?? null);
      }
      if (delivery.sent) {
        delivered += 1;
        // The held link just went out: now the Bazaar portal can have it too.
        // Awaited (not after()) — this runs in a cron, which may exit first.
        try {
          const { notifyBazaarPortalApprovalLinks } = await import(
            "@/lib/bazaar-portal-sync"
          );
          await notifyBazaarPortalApprovalLinks({
            tenantId: tId,
            orderIds: [(order as Order).id],
          });
        } catch (notifyErr) {
          console.error(
            "[bazaar-portal-sync] queued approval link notify failed:",
            notifyErr instanceof Error ? notifyErr.message : notifyErr
          );
        }
      }
    } catch (err) {
      console.error(
        "[proof-gate] queued approval delivery failed:",
        err instanceof Error ? err.message : err
      );
      await alertIfLate(null);
    }
  }
  return { delivered, checked };
}

export async function createNotification(
  client: Client,
  params: {
    order: Order;
    tenantName: string;
    type: NotificationType;
    channel: NotificationChannel;
    staffNote?: string | null;
    /** Optional staff override for the destination address/number. */
    toEmail?: string | null;
    toPhone?: string | null;
    /** Extra approval recipients (CC) beyond the primary customer email. */
    ccEmails?: string[] | null;
    extraSmsPhones?: string[] | null;
    /** When true, persist ccEmails onto the customer for future orders. */
    saveCcToAccount?: boolean | null;
    /** See deliverNotification's saveContact doc — default false/omitted. */
    saveContact?: boolean | null;
    createdBy?: string | null;
    subject?: string | null;
    messageBody?: string | null;
    /** Other cards in the same multi-part order — each gets its own approval row. */
    groupOrderIds?: string[] | null;
  }
) {
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();

  if (params.type === "customer_approval") {
    scheduleLayerPreviews(params.order);
  }

  const { data: notification, error } = await client
    .from("job_notifications")
    .insert({
      tenant_id: params.order.tenant_id,
      order_id: params.order.id,
      type: params.type,
      channel: params.channel,
      token_expires_at: expiresAt,
      staff_note: params.staffNote ?? null,
      status: "pending",
      created_by: params.createdBy ?? null,
    })
    .select("*")
    .single();

  if (error) throw new Error(error.message);

  if (params.type === "customer_approval") {
    await expireOtherApprovalRequests(
      client,
      params.order.id,
      notification.id as string
    );
  }

  if (params.type === "customer_approval") {
    try {
      await snapshotApprovalFiles(client, (notification as JobNotification).id);
    } catch (err) {
      console.error("[approval-snapshot] failed:", err);
    }
  }

  const extraNotificationIds: string[] = [];
  const timerOrderIds = [params.order.id];
  // Missing Info on a multi-part order: one link covers every part that is in
  // the same column (one upload page with a slot per line / SKU) instead of
  // a separate message per card (Hayk 2026-11-08 item 36). Sibling rows are
  // created here but only this card's row is delivered.
  if (params.type === "missing_info") {
    try {
      const members = await listOrderGroupMembers(
        client,
        params.order.tenant_id,
        params.order
      );
      for (const member of members) {
        if (
          member.id === params.order.id ||
          !member.column_id ||
          member.column_id !== params.order.column_id
        ) {
          continue;
        }
        const { data: extra, error: extraErr } = await client
          .from("job_notifications")
          .insert({
            tenant_id: params.order.tenant_id,
            order_id: member.id,
            type: params.type,
            channel: params.channel,
            token_expires_at: expiresAt,
            staff_note: params.staffNote ?? null,
            status: "pending",
            created_by: params.createdBy ?? null,
          })
          .select("id")
          .single();
        if (extraErr) {
          console.error("[missing-info-group] sibling row failed:", extraErr.message);
          continue;
        }
        extraNotificationIds.push(extra.id as string);
        timerOrderIds.push(member.id);
      }
    } catch (err) {
      console.error("[missing-info-group] failed to load same-column siblings:", err);
    }
  }

  if (params.type === "customer_approval") {
    const extraIds = new Set<string>(
      (params.groupOrderIds ?? []).filter(
        (id) => typeof id === "string" && id && id !== params.order.id
      )
    );
    try {
      const members = await listOrderGroupMembers(
        client,
        params.order.tenant_id,
        params.order
      );
      for (const member of members) {
        if (
          member.id !== params.order.id &&
          member.column_id &&
          member.column_id === params.order.column_id
        ) {
          extraIds.add(member.id);
        }
      }
    } catch (err) {
      console.error("[approval-group] failed to load same-column siblings:", err);
    }
    for (const orderId of extraIds) {
      const { data: extraOrder } = await client
        .from("orders")
        .select("*")
        .eq("id", orderId)
        .maybeSingle();
      if (extraOrder) {
        scheduleLayerPreviews(extraOrder as Order);
      }
      const { data: extra, error: extraErr } = await client
        .from("job_notifications")
        .insert({
          tenant_id: params.order.tenant_id,
          order_id: orderId,
          type: params.type,
          channel: params.channel,
          token_expires_at: expiresAt,
          staff_note: params.staffNote ?? null,
          status: "pending",
          created_by: params.createdBy ?? null,
        })
        .select("*")
        .single();
      if (extraErr) throw new Error(extraErr.message);
      extraNotificationIds.push(extra.id as string);
      timerOrderIds.push(orderId);
      await expireOtherApprovalRequests(client, orderId, extra.id as string);
      try {
        await snapshotApprovalFiles(client, extra.id as string);
      } catch (err) {
        console.error("[approval-snapshot] failed:", err);
      }
    }
  }

  const actionUrl =
    params.type === "customer_approval"
      ? await resolveCustomerApprovalActionUrl(
          client,
          params.order,
          (notification as JobNotification).token
        )
      : await respondCustomerUrl(
          client,
          params.order.tenant_id,
          notification.token as string
        );
  let warning: string | null = null;

  // Beta: hold the customer approval link until the light proof is built. Leave
  // the notification pending (undelivered); the approval-previews cron delivers
  // it automatically once the proof is ready. Off unless the tenant is listed in
  // PROOF_GATE_SEND_TENANTS — otherwise the send goes out immediately as before.
  const wantsCustomerSend =
    params.channel === "email" ||
    params.channel === "sms" ||
    params.channel === "both";
  let gateQueued = false;
  if (
    wantsCustomerSend &&
    params.type === "customer_approval" &&
    isProofGateSendTenant(params.order.tenant_id)
  ) {
    try {
      const { isStoredProofFresh } = await import(
        "@/lib/approval-layer-previews"
      );
      // Hold the link when the proof is missing OR stale for the current Final
      // file — not just when it is absent. Otherwise a new upload to an order
      // that already had a proof sends the old proof's link immediately.
      gateQueued = !(await isStoredProofFresh(params.order));
    } catch (err) {
      console.error("[proof-gate] readiness check failed:", err);
      gateQueued = false;
    }
  }

  if (gateQueued) {
    await logActivity(client, {
      tenantId: params.order.tenant_id,
      orderId: params.order.id,
      actor: params.createdBy ?? null,
      action: "approval_queued",
      metadata: buildHeldApprovalMetadata({
        channel: params.channel,
        notificationId: notification.id as string,
        siblingNotificationIds: extraNotificationIds,
        toEmail: params.toEmail,
        toPhone: params.toPhone,
        ccEmails: params.ccEmails,
        extraSmsPhones: params.extraSmsPhones,
        saveCcToAccount: params.saveCcToAccount,
        saveContact: params.saveContact,
        subject: params.subject,
        messageBody:
          params.channel === "sms" ? null : params.messageBody,
      }),
    });
  } else if (
    params.channel === "email" ||
    params.channel === "sms" ||
    params.channel === "both"
  ) {
    const delivery = await deliverNotification(client, {
      notification: notification as JobNotification,
      order: params.order,
      tenantName: params.tenantName,
      channel: params.channel,
      staffNote: params.staffNote,
      toEmail: params.toEmail,
      toPhone: params.toPhone,
      saveContact: params.saveContact,
      ccEmails: params.ccEmails,
      extraSmsPhones: params.extraSmsPhones,
      saveCcToAccount: params.saveCcToAccount,
      subject: params.subject,
      messageBody:
        (params.channel === "email" || params.channel === "both") &&
        params.messageBody
          ? injectApprovalLink(params.messageBody, actionUrl)
          : params.messageBody,
      actorUserId: params.createdBy,
    });
    if (!delivery.sent) {
      throw new Error(
        delivery.error ?? deliveryErrorMessage(params.channel)
      );
    }
    const smsRequested =
      params.channel === "sms" || params.channel === "both";
    const smsSent =
      delivery.channel === "sms" || delivery.channel === "both";
    if (smsRequested && !smsSent) {
      throw new Error(delivery.error ?? deliveryErrorMessage("sms"));
    }
    if (extraNotificationIds.length > 0 && delivery.channel) {
      await client
        .from("job_notifications")
        .update({
          channel: delivery.channel,
          status: "sent",
          created_at: new Date().toISOString(),
        })
        .in("id", extraNotificationIds);
    }
    warning = delivery.error ?? null;
  } else if (params.channel === "manual") {
    if (extraNotificationIds.length > 0) {
      await client
        .from("job_notifications")
        .update({ channel: "manual", status: "pending" })
        .in("id", extraNotificationIds);
    }
    await logActivity(client, {
      tenantId: params.order.tenant_id,
      orderId: params.order.id,
      actor: params.createdBy ?? null,
      action: "approval_manual",
      metadata: {
        type: params.type,
        notificationId: notification.id,
      },
    });
  } else if (params.channel !== "none") {
    console.info(`[notification-link:${params.type}] ${actionUrl}`);
    await logActivity(client, {
      tenantId: params.order.tenant_id,
      orderId: params.order.id,
      actor: params.createdBy ?? null,
      action: "customer_notified",
      metadata: { type: params.type, channel: params.channel },
    });
  }

  if (
    (params.type === "customer_approval" || params.type === "missing_info") &&
    params.channel !== "none"
  ) {
    await stopTimersAfterCustomerNotify({
      tenantId: params.order.tenant_id,
      orderIds: timerOrderIds,
    });
  }

  // Bazaar portal: hand it the approval link (skipped while the proof gate is
  // still holding the send, and when staff chose not to notify at all).
  if (
    params.type === "customer_approval" &&
    params.channel !== "none" &&
    !gateQueued
  ) {
    scheduleBazaarApprovalLinkNotify(params.order.tenant_id, timerOrderIds);
  }

  // Missing info: our note ("what's missing") becomes the card's reason, so the
  // partner portal shows it ("We need: …") and the card shows who asked and why
  // (Hayk 2026-11-13). Same path as a reason typed when moving into Hold.
  const missingNote =
    params.type === "missing_info" && typeof params.staffNote === "string"
      ? params.staffNote.replace(/\s+/g, " ").trim().slice(0, 500)
      : "";
  if (missingNote && params.channel !== "none") {
    for (const orderId of timerOrderIds) {
      try {
        await logActivity(client, {
          tenantId: params.order.tenant_id,
          orderId,
          actor: params.createdBy ?? null,
          action: "hold_reason",
          metadata: {
            reason: missingNote,
            columnName: "Missing Info",
            via: "missing_info_request",
            notificationId: notification.id,
          },
        });
      } catch (err) {
        console.error("[notifications] missing-info reason log failed", err);
      }
    }
    try {
      const { scheduleBazaarPortalCurrentColumn } = await import("@/lib/bazaar-portal-sync");
      scheduleBazaarPortalCurrentColumn({
        tenantId: params.order.tenant_id,
        orderIds: timerOrderIds,
        holdReason: missingNote,
      });
    } catch (err) {
      console.error("[notifications] bazaar-portal-sync (missing info)", err);
    }
  }

  return { notification, actionUrl, warning, queued: gateQueued };
}

/**
 * Resolves the board column an order should move to when the customer submits
 * the requested information, based on the configured notify rule for the order's
 * current column.
 */
async function customerRepliedColumnId(
  client: Client,
  tenantId: string
): Promise<string | null> {
  const { data } = await client
    .from("board_columns")
    .select("id")
    .eq("tenant_id", tenantId)
    .ilike("name", "Customer Replied")
    .limit(1)
    .maybeSingle();
  return (data?.id as string | null) ?? null;
}

/**
 * Public wrapper (additive): the column a Missing Info card returns to when the
 * customer supplies what was asked — same rule the missing-info link uses.
 */
export async function missingInfoReturnColumnId(
  client: Client,
  order: Order
): Promise<string | null> {
  return missingInfoTargetColumn(client, order);
}

async function missingInfoTargetColumn(
  client: Client,
  order: Order
): Promise<string | null> {
  const { data: rules } = await client
    .from("automation_rules")
    .select("*")
    .eq("tenant_id", order.tenant_id)
    .eq("trigger", "on_enter_column")
    .eq("from_column", order.column_id)
    .eq("enabled", true);

  const rule = (rules ?? []).find(
    (r) =>
      (r.config as { action?: string; notify_type?: string })?.action ===
        "notify" &&
      (r.config as { notify_type?: string })?.notify_type === "missing_info"
  );
  const fromRule = (rule?.to_column as string | null) ?? null;
  if (fromRule) return fromRule;
  return customerRepliedColumnId(client, order.tenant_id);
}

/** Rejection reference files uploaded on this approval link (never throws). */
async function loadApprovalReferenceFiles(
  admin: Client,
  notificationId: string,
  orderId: string
): Promise<CustomerReferenceFile[]> {
  try {
    const [{ data: assets }, { data: order }] = await Promise.all([
      admin
        .from("assets")
        .select("id, file_name, mime_type, size, storage_path")
        .eq("notification_id", notificationId)
        .order("created_at", { ascending: true }),
      admin.from("orders").select("specs").eq("id", orderId).maybeSingle(),
    ]);
    const skus = normalizeSkus(
      (order?.specs as { skus?: unknown } | null)?.skus
    );
    return toCustomerReferenceFiles(
      (assets ?? []) as {
        id: string;
        file_name: string;
        mime_type: string | null;
        size: number | null;
        storage_path: string | null;
      }[],
      skus
    );
  } catch (err) {
    console.error(
      "[respond] reference files lookup failed:",
      err instanceof Error ? err.message : err
    );
    return [];
  }
}

/**
 * Records a customer's response to a notification and applies the configured
 * card movement. Returns the resolved customer response value.
 *
 * - customer_approval: moves to the notify rule's target columns when configured
 *   (approved / rejected), otherwise falls back to on_approval_result rules.
 * - missing_info: moves the order to the notify rule's target column.
 */
export async function respondToNotification(
  admin: Client,
  params: {
    token: string;
    response: CustomerResponse;
    note?: string | null;
    /** What the customer's page showed (approvalSeenKey). */
    seen?: string | null;
  }
) {
  const { data: notification } = await admin
    .from("job_notifications")
    .select("*")
    .eq("token", params.token)
    .maybeSingle();

  if (!notification) {
    return {
      ok: false as const,
      error: "This link is invalid or has already been used.",
      status: 404,
    };
  }
  if (notification.status === "responded") {
    return {
      ok: false as const,
      error: "Thank you — we already received your response.",
      status: 409,
    };
  }
  if (notification.status === "expired") {
    return {
      ok: false as const,
      error:
        "This request was replaced or closed. Please use the newest link.",
      status: 410,
    };
  }
  if (
    notification.token_expires_at &&
    new Date(notification.token_expires_at).getTime() < Date.now()
  ) {
    await admin
      .from("job_notifications")
      .update({ status: "expired" })
      .eq("id", notification.id);
    return {
      ok: false as const,
      error: "This link has expired. Please contact us directly.",
      status: 410,
    };
  }

  if (
    notification.type === "missing_info" &&
    params.response === "info_submitted"
  ) {
    const note = params.note?.trim() ?? "";
    const { count } = await admin
      .from("assets")
      .select("id", { count: "exact", head: true })
      .eq("notification_id", notification.id);
    if (!note && (count ?? 0) === 0) {
      return {
        ok: false as const,
        error: "Please attach a file or leave a note before sending.",
        status: 400,
      };
    }
  }

  // Move the order / log activity before marking the notification responded so
  // Realtime subscribers see the final column when the notification event fires.
  if (notification.type === "customer_approval") {
    if (
      params.response === "changes_requested" &&
      !(params.note?.trim())
    ) {
      return {
        ok: false as const,
        error: "Please tell us why the proof was not approved.",
        status: 400,
      };
    }
    // Lock what they decided on, before the card moves or anyone edits it.
    const lock = await buildApprovalLock(
      admin,
      notification.order_id as string
    ).catch((err) => {
      console.error("[approval-lock] build failed:", err);
      return null;
    });
    if (lock) {
      if (
        params.response === "approved" &&
        params.seen &&
        !approvalSeenMatches(params.seen, approvalSeenKey(lock, lock.proof))
      ) {
        return {
          ok: false as const,
          error:
            "This proof was updated after you opened it. Please refresh the page and review it again.",
          status: 409,
        };
      }
      await saveApprovalLock(admin, notification.id as string, lock);
    }
    const moveResult = customerResponseToApprovalResult(params.response);
    // Reference images the customer attached while requesting changes
    // (uploaded just before this call). Additive: recorded on the "rejected"
    // activity so History shows them; never blocks the response.
    const referenceFiles =
      params.response === "changes_requested"
        ? await loadApprovalReferenceFiles(
            admin,
            notification.id as string,
            notification.order_id as string
          )
        : [];
    if (params.response === "approved") {
      await syncApprovalChanged(admin, notification.order_id as string, true);
    }
    if (moveResult) {
      await onApprovalResult(admin, {
        tenantId: notification.tenant_id,
        orderId: notification.order_id,
        result: moveResult,
        note: params.note?.trim() || null,
        ...(referenceFiles.length > 0 ? { referenceFiles } : {}),
      });
    }
  } else if (notification.type === "ready_to_ship") {
    // View/acknowledge only — do not move the order off Ready to Ship.
    await logActivity(admin, {
      tenantId: notification.tenant_id,
      orderId: notification.order_id,
      actor: null,
      action: "customer_replied",
      metadata: {
        via: "customer",
        type: "ready_to_ship",
        note: params.note?.trim() || null,
      },
    });
  } else {
    const { data: order } = await admin
      .from("orders")
      .select("*")
      .eq("id", notification.order_id)
      .maybeSingle();
    if (order) {
      const target = await missingInfoTargetColumn(admin, order as Order);
      if (target) {
        const { data: column } = await admin
          .from("board_columns")
          .select("name, kind")
          .eq("id", target)
          .maybeSingle();
        await admin
          .from("orders")
          .update({
            column_id: target,
            last_moved_at: new Date().toISOString(),
          })
          .eq("id", notification.order_id);
        await maybeStopWorkTimersOnColumnEnter({
          tenantId: notification.tenant_id,
          orderId: notification.order_id,
          column: {
            kind: (column as { kind?: string } | null)?.kind,
            name: (column as { name?: string } | null)?.name,
          },
        });
        const fromColumnId = (order as { column_id?: string }).column_id;
        if (fromColumnId) {
          const { data: fromColumn } = await admin
            .from("board_columns")
            .select("name")
            .eq("id", fromColumnId)
            .maybeSingle();
          await maybeStopPrepressTimersOnColumnLeave({
            tenantId: notification.tenant_id,
            orderId: notification.order_id,
            fromColumn: {
              name: (fromColumn as { name?: string } | null)?.name,
            },
            toColumn: {
              name: (column as { name?: string } | null)?.name,
            },
          });
        }
        await logActivity(admin, {
          tenantId: notification.tenant_id,
          orderId: notification.order_id,
          actor: null,
          action: "customer_replied",
          metadata: {
            via: "customer",
            from: (order as { column_id?: string }).column_id ?? null,
            to: target,
            toName: (column as { name: string } | null)?.name ?? null,
            note: params.note?.trim() || null,
          },
        });
        try {
          const { scheduleBazaarPortalCurrentColumn } = await import("@/lib/bazaar-portal-sync");
          scheduleBazaarPortalCurrentColumn({
            tenantId: notification.tenant_id,
            orderIds: [notification.order_id],
          });
        } catch (err) {
          console.error("[bazaar-portal-sync] schedule failed:", err instanceof Error ? err.message : err);
        }
      } else {
        await logActivity(admin, {
          tenantId: notification.tenant_id,
          orderId: notification.order_id,
          actor: null,
          action: "customer_replied",
          metadata: {
            via: "customer",
            note: params.note?.trim() || null,
          },
        });
      }
    } else {
      await logActivity(admin, {
        tenantId: notification.tenant_id,
        orderId: notification.order_id,
        actor: null,
        action: "customer_replied",
        metadata: {
          via: "customer",
          note: params.note?.trim() || null,
        },
      });
    }
  }

  await admin
    .from("job_notifications")
    .update({
      status: "responded",
      customer_response: params.response,
      customer_note: params.note?.trim() || null,
      responded_at: new Date().toISOString(),
    })
    .eq("id", notification.id);

  if (notification.type === "customer_approval") {
    await expireOtherApprovalRequests(
      admin,
      notification.order_id,
      notification.id
    );
  }

  return { ok: true as const, type: notification.type as NotificationType };
}
