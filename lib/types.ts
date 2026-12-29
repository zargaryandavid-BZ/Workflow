import type { EmergencyBalanceConfig } from "@/lib/emergency-balance";
import type { WebhookSourceStyles } from "@/lib/webhook-source-styles";
import type { ShippingPickupLocation } from "@/lib/pickup-locations";

export type {
  WebhookSourceStyleEntry,
  WebhookSourceStyles,
} from "@/lib/webhook-source-styles";

export type { EmergencyBalanceConfig } from "@/lib/emergency-balance";

export type Role =
  | "admin"
  | "preprod_owner"
  | "prepress"
  | "designer"
  | "account_manager"
  | "member";

export type ColumnKind = "normal" | "exception" | "approval" | "done" | "ready_to_ship";

/** HP Indigo press an order runs on. Null = no press (e.g. apparel/shipping-only). */
export type PressType = "6K" | "15K";

/** 5-step shop-floor status tag. Null = not started / not applicable. */
export type ProductionStage =
  | "printing"
  | "lamination"
  | "uv"
  | "cutting"
  | "folding";

/** Which bucket of the shared Priority List an order is queued in for its press. */
export type DailyPriorityBucket = "today" | "tomorrow";

export type CustomFieldType =
  | "text"
  | "number"
  | "select"
  | "date"
  | "checkbox";

/** Tenant / order source of product specifications. */
export type IntegrationMode = "local" | "connected";

export type CrmSpecType =
  | "text"
  | "number"
  | "select"
  | "multi_select"
  | "dimensions"
  | "boolean";

export type CrmSpecOption = {
  option_id: string;
  label: string;
};

export type CrmSpec = {
  key: string;
  label: string;
  type: CrmSpecType;
  display_value: string | null;
  value: unknown;
};

export type CrmLineItem = {
  product_id?: string | null;
  product_name?: string | null;
  specifications?: CrmSpec[];
};

export type CrmSnapshot = {
  line_items?: CrmLineItem[];
};

export type UserSpecOverride = {
  display_value: string;
  value: unknown;
};

export type ApprovalStatus = "pending" | "approved" | "rejected";

export type AutomationTrigger =
  | "on_enter_column"
  | "on_approval_result"
  | "on_job_created"
  | "on_column_idle"
  | "on_shipping_opt_selected";

export type NotificationType = "missing_info" | "customer_approval" | "ready_to_ship";

export type NotificationChannel = "email" | "sms" | "both" | "none" | "manual";

/**
 * Customer preference for every customer notification (approval, missing info,
 * ready to ship / pickup, shipped, automatic stage messages). "both" = Email + SMS.
 */
export type PreferredChannel = "sms" | "email" | "both";

export type NotificationStatus = "pending" | "sent" | "responded" | "expired";

export type CustomerResponse =
  | "approved"
  | "changes_requested"
  | "info_submitted";

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  /** Warning animation settings (admin-controlled) */
  warning_opacity: number;   // 5–100, default 30
  warning_speed_ms: number;  // 500–8000, default 2500
  warning_spread_px: number; // 1–20, default 3
  /**
   * Weekdays that count toward stale-card day thresholds.
   * Same numbering as Date.getDay(): 0 = Sunday … 6 = Saturday.
   * Default Mon–Fri: [1, 2, 3, 4, 5].
   */
  warning_working_days: number[];
  /**
   * Emergency / Urgency view rules (per board column id).
   * See lib/emergency-balance.ts — empty conditions = no warning for that column.
   */
  emergency_balance?: EmergencyBalanceConfig | Record<string, unknown> | null;
  /** Last successful Settings → Fields catalog import URL. */
  catalog_import_url?: string | null;
  /** Default for new orders. Existing orders keep their own `integration_mode`. */
  integration_mode?: IntegrationMode;
  /** CRM v2 catalog feed URL used by Connected mode. */
  crm_catalog_url?: string | null;
  /** Designer / pre-press hourly rates keyed by user id. */
  payroll_rates?: Record<string, number>;
}

export interface Profile {
  id: string;
  full_name: string | null;
  avatar_url: string | null;
  /** Staff SMS / contact number (E.164 preferred). */
  phone?: string | null;
  created_at?: string;
}

/** Team member row for settings UI (memberships + profile + auth email). */
export interface TeamMemberRow {
  user_id: string;
  role: Role;
  created_at: string;
  /** External / outsourced teammate for this tenant. */
  outsourced: boolean;
  profile: Profile | null;
  email: string | null;
  pending: boolean;
}

export interface Membership {
  user_id: string;
  tenant_id: string;
  role: Role;
  created_at: string;
  outsourced?: boolean;
}

export type VisibilityMode = "all" | "roles" | "individuals";

export interface BoardColumn {
  id: string;
  tenant_id: string;
  name: string;
  position: number;
  kind: ColumnKind;
  color: string | null;
  image_url: string | null;
  /** Roles allowed to move an order INTO this column. null = everyone. */
  drop_in_roles: Role[] | null;
  /** Roles allowed to move an order OUT OF this column. null = everyone. */
  drop_out_roles: Role[] | null;
  /** @deprecated Use visibility_mode / visibility_roles / visibility_users_v2 */
  visible_to_roles: string[];
  /** @deprecated Use visibility_mode / visibility_roles / visibility_users_v2 */
  visible_to_users: string[];
  /** New unified visibility: 'all' | 'roles' | 'individuals'. Defaults to 'all'. */
  visibility_mode: VisibilityMode;
  visibility_roles: string[];
  visibility_users_v2: string[];
}

export interface Tag {
  id: string;
  tenant_id: string;
  name: string;
  color: string;
  description: string | null;
  position: number;
  created_at: string;
  updated_at: string;
  /** When true, setting/changing an order to this tag sends configured notifications. */
  notify_enabled?: boolean;
  notify_send_email?: boolean;
  notify_send_sms?: boolean;
  /** customer | designer | owner | custom */
  notify_recipients?: string[];
  notify_custom_email?: string | null;
  notify_custom_phone?: string | null;
  notify_email_subject?: string | null;
  notify_email_body?: string | null;
  notify_sms_body?: string | null;
}

export interface Customer {
  id: string;
  tenant_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  preferred_channel: PreferredChannel;
  /** When staff last saved preferred_channel on purpose (null = never; DB default). */
  preferred_channel_set_at?: string | null;
  /** Default board priority 1–5 for new orders from this customer. */
  default_priority_score?: number | null;
  /** Bazaar CRM customer id (stamped from webhooks). */
  crm_customer_id?: string | null;
  /** Additional approval/notification recipients (CC) applied to every order. */
  cc_emails?: string[] | null;
  /** Customer-owned FedEx account for third-party shipping. */
  fedex_account_number?: string | null;
  created_at: string;
  updated_at?: string;
}

/** Extra company member saved on a customer (review/approval notify). */
export interface CustomerContact {
  id: string;
  tenant_id: string;
  customer_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  created_at: string;
  updated_at?: string;
}

export interface CustomerWithStats extends Customer {
  order_count: number;
  last_order_at: string | null;
}

export interface CustomerOrderSummary {
  id: string;
  title: string;
  created_at: string;
  column_id: string;
  column_name: string | null;
}

export interface OrderSpecs {
  size?: string;
  quantity?: number;
  stock?: string;
  finish?: string;
  color?: string;
  /** Floor / press notes printed on the Job Ticket. */
  production_notes?: string | null;
  /** When true, order needs Application (rollers); shows card icon + production date. */
  application?: boolean;
  /** Working days required for application when `application` is true. */
  application_days?: number | null;
  /**
   * Optional warehouse container confirmation (SMS / COMBO STOCK). Does not
   * block Ready-to-Ship or pickup. See lib/warehouse-stock.ts.
   */
  warehouse_stock_confirmed?: boolean;
  warehouse_stock_confirmed_at?: string | null;
  warehouse_stock_confirmed_by?: string | null;
  warehouse_stock_sms_sent_at?: string | null;
  warehouse_stock_confirm_secret?: string | null;
  /** CRM order number (e.g. "ORD-2026-15643") — shown as "CRM …" on portal/website cards. */
  crm_order_number?: string | null;
  /** Portal/website order number (e.g. "BZ-529") — shown as "Portal …" on CRM cards. */
  portal_order_number?: string | null;
  /** Webhook billing / payment info shown on the card globe popover. */
  billing?: {
    source_url?: string | null;
    payment_status?: "partial" | "full" | null;
    deposit?: number | null;
    balance?: number | null;
  };
  /** CRM due mode: fixed calendar date vs N working days after approval. */
  due_date_mode?: "fixed" | "after_approval" | null;
  /** Working days (Mon–Fri) when mode is after_approval. */
  due_processing_days?: number | null;
  /** When CRM materialized the calendar due date. */
  due_anchor_at?: string | null;
  /** Human label from CRM quote/PDF (e.g. "5 working days after approval"). */
  due_date_label?: string | null;
  /** Easy branching: set | pending_approval | none. */
  due_date_status?: "set" | "pending_approval" | "none" | null;
  /** Board priority score 1–5 shown as a colored circle before the order number. */
  priority_score?: number | null;
  /** Extra approval/notification recipients (CC) saved on THIS order. */
  notify_cc_emails?: string[] | null;
  /**
   * How priority_score was set: `customer` = company default (may sync when
   * company priority changes); `manual` = card override (never auto-updated).
   */
  priority_source?: "customer" | "manual" | null;
  /** CRM starred / key account — gold star on the board card. */
  is_key_account?: boolean;
  /** CRM rush / attention job — triangle icon on the board card. */
  rush?: boolean;
  /** Bazaar reorder (reprint) markers — stamped additively by the order webhook. */
  is_reorder?: boolean;
  /** Original order number this card is a reprint of ("born-from"). */
  reorder_of?: string;
  /** Exact reorders skip proofing (files already approved). */
  no_proof_needed?: boolean;
  /** "exact" | "changed" reorder kind from Bazaar. */
  reorder_mode?: string;
  /** Board label(s) from Bazaar, e.g. ["Reorder — no approval needed"]. */
  reorder_tags?: string[];
  /** Suggested board color for a reorder card (e.g. "#7c3aed"). */
  card_color?: string;
  /** Exact reorder wanted Prepress but no Prepress column was found — route manually. */
  reorder_prepress_routing_failed?: boolean;
  [key: string]: unknown;
}

export interface Order {
  id: string;
  tenant_id: string;
  column_id: string;
  customer_id: string | null;
  tag_id: string | null;
  title: string;
  description: string | null;
  internal_note: string | null;
  specs: OrderSpecs;
  priority: "low" | "normal" | "high" | "urgent";
  due_date: string | null;
  position: number;
  created_by: string | null;
  removed_at: string | null;
  removed_by: string | null;
  created_at: string;
  updated_at: string;
  last_moved_at: string | null;
  /**
   * Webhook payload `source` key when created via inbound webhook.
   * `null` for manually created cards (no source label on the board).
   * Empty string means webhook with no/unknown source → Integrations "other" style.
   */
  webhook_source: string | null;
  /** Order lock — set when a member freezes the card; only admin + locker can clear. */
  locked_by?: string | null;
  locked_by_name?: string | null;
  lock_reason?: string | null;
  locked_at?: string | null;
  /** CRM order id when ingested from webhook (unique per tenant when set). */
  crm_order_id?: string | null;
  crm_updated_at?: string | null;
  /** Full CRM order snapshot (line items + specs) as received. */
  crm_snapshot?: CrmSnapshot | null;
  /** Sticky per-key spec edits. CRM webhooks must not overwrite these keys. */
  user_overrides?: Record<string, UserSpecOverride> | null;
  /**
   * Frozen at create time. `connected` renders from crm_snapshot + user_overrides.
   * `local` / null uses custom_field_values.
   */
  integration_mode?: IntegrationMode | null;
  /**
   * Computed at fetch time (not stored): the card's 1-based position in its
   * designer's Start + In Progress queue. null when the card has no designer or
   * is outside those columns. Used for the on-card queue rank badge.
   */
  queue_rank?: number | null;
  /**
   * Computed at query time: titles of the other cards marked "ship together"
   * with this one (lib/ship-together.ts). Empty / missing = ships alone.
   */
  ship_together_titles?: string[];
  /** HP Indigo press this order runs on. Null = no press (e.g. apparel/shipping-only). */
  press?: PressType | null;
  /** 5-step shop-floor status tag, staff-editable from the card. Null = not started. */
  production_stage?: ProductionStage | null;
  /** Shared Priority List: which bucket (today/tomorrow) for this order's press. */
  daily_priority_bucket?: DailyPriorityBucket | null;
  /** Shared Priority List: sort order within press+bucket. Lower = higher priority. */
  daily_priority_rank?: number | null;
  /** Shared Priority List: staff "done" checkbox. */
  daily_priority_done?: boolean;
  daily_priority_done_at?: string | null;
  /** Shared Priority List: short free-text note (e.g. "1000 pieces, hand") shown next to the order so it can be read/texted without opening the board. */
  daily_priority_note?: string | null;
}

export type CardWarningColor = "amber" | "orange" | "red" | "purple" | "blue" | "pink";

export interface CardWarningRule {
  id: string;
  tenant_id: string;
  name: string;
  threshold_days: number;
  color: CardWarningColor;
  apply_to_columns: string[];
  enabled: boolean;
  position: number;
  created_at: string;
}

export interface CustomField {
  id: string;
  tenant_id: string;
  name: string;
  field_type: CustomFieldType;
  options: string[];
  position: number;
  required: boolean;
}

export interface FieldLinkMapping {
  id: string;
  link_id: string;
  source_value: string;
  target_value: string;
}

export interface FieldLink {
  id: string;
  tenant_id: string;
  source_field_id: string;
  target_field_id: string;
  created_at: string;
  field_link_mappings: FieldLinkMapping[];
}

export interface CustomFieldValue {
  id: string;
  order_id: string;
  custom_field_id: string;
  value: unknown;
}

export interface Asset {
  id: string;
  tenant_id: string;
  order_id: string;
  /** When set, this file is artwork for the SKU with matching specs.skus[].id */
  sku_key: string | null;
  notification_id?: string | null;
  file_name: string;
  storage_path: string | null;
  /** Public URL for webhook-provided artwork (no Storage upload). */
  external_url?: string | null;
  mime_type: string | null;
  size: number | null;
  uploaded_by: string | null;
  /**
   * Locked internal reference image (the CRM/manager attachment). Designers
   * can't delete/replace it and it is never sent to the customer. Requires
   * migration 0075_assets_is_locked.
   */
  is_locked?: boolean;
  created_at: string;
}

export interface OrderSkuImage {
  id: string;
  tenant_id: string;
  order_id: string;
  sku_id: string;
  file_name: string;
  file_size: number | null;
  mime_type: string | null;
  storage_path: string;
  position: number;
  created_at: string;
}

export interface OrderSkuImageWithUrl extends OrderSkuImage {
  signed_url: string | null;
  /** True when this preview is backed by `assets` (e.g. webhook artwork_url). */
  from_asset?: boolean;
  /** Same file under different signed URLs / asset rows. */
  artwork_fingerprint?: string;
}

export interface WebhookConfig {
  id: string;
  tenant_id: string;
  secret_key: string;
  enabled: boolean;
  label: string;
  excluded_products: string[];
  source_styles: WebhookSourceStyles;
  /** Bazaar API base for portal status callbacks (Settings → Integrations). */
  bazaar_api_url?: string | null;
  /** brokerId → osk_ inbound key map. */
  /** Map of Bazaar brokerId -> osk_ inbound key for portal status callbacks. */
  bazaar_portal_inbound_keys?: Record<string, string> | null;
  /** Optional display names for Partner keys rows (same brokerIds). */
  bazaar_portal_partner_labels?: Record<string, string> | null;
  /** send_receive = both, receive_only = outbound status only. */
  bazaar_portal_partner_modes?: Record<
    string,
    "send_receive" | "receive_only"
  > | null;
  /** When false (default), never POST portal status to Bazaar. */
  bazaar_portal_sync_enabled?: boolean;
  /** Optional Admin one-click handshake secret (not wh_live_ / osk_). */
  bazaar_connect_secret?: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface WebhookHistoryEntry {
  id: string;
  tenant_id: string;
  webhook_config_id: string;
  request_payload: Record<string, unknown> | null;
  request_raw: string | null;
  response_payload: Record<string, unknown> | null;
  response_status: number;
  success: boolean;
  error_message: string | null;
  order_ids: string[];
  order_numbers: string[];
  created_at: string;
}

export interface Approval {
  id: string;
  tenant_id: string;
  order_id: string;
  status: ApprovalStatus;
  token: string;
  customer_email: string | null;
  comment: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface AutomationRule {
  id: string;
  tenant_id: string;
  trigger: AutomationTrigger;
  from_column: string | null;
  to_column: string | null;
  config: Record<string, unknown>;
  enabled: boolean;
  created_at: string;
}

export type ButtonAutomationActionType =
  | "copy_link"
  | "send_email"
  | "send_sms"
  | "generate_pdf"
  | "generate_packing_slip"
  | "print_packing_slip"
  | "request_approval";

export type ButtonAutomationEmailRecipient =
  | "customer"
  | "designer"
  | "custom";

export interface ButtonAutomationEmailConfig {
  recipient?: ButtonAutomationEmailRecipient;
  custom_email?: string;
  subject_template?: string;
}

export type ButtonAutomationSmsRecipient = "customer" | "custom";

export interface ButtonAutomationSmsConfig {
  recipient?: ButtonAutomationSmsRecipient;
  /** Fixed E.164 phone number when recipient is "custom". */
  custom_phone?: string;
  /** Message body — supports {{order_number}}, {{customer_name}}, {{due_date}}, {{product}}, {{assigned_to}}. */
  body_template?: string;
}

export interface ButtonAutomation {
  id: string;
  tenant_id: string;
  name: string;
  icon: string | null;
  action_type: ButtonAutomationActionType;
  column_ids: string[];
  config: ButtonAutomationEmailConfig | ButtonAutomationSmsConfig | Record<string, never>;
  position: number;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export type NotificationRuleRecipient = "customer" | "staff" | "both";

export type NotificationRuleTrigger = "on_enter_column" | "on_job_created";

export interface NotificationRule {
  id: string;
  tenant_id: string;
  name: string;
  trigger: NotificationRuleTrigger;
  column_id: string | null;
  send_email: boolean;
  send_sms: boolean;
  recipient: NotificationRuleRecipient;
  email_subject: string;
  email_body: string;
  sms_body: string;
  /** Fixed phone number to send SMS to. If empty, falls back to customer/staff phone from the order. */
  sms_to_phone: string;
  send_webhook: boolean;
  webhook_url: string;
  webhook_body_template: string;
  /** Custom HTTP headers sent with the webhook request. */
  webhook_headers: Record<string, string>;
  enabled: boolean;
  position: number;
  created_at: string;
  /** Who among staff receives this notification. */
  recipient_mode: VisibilityMode;
  /** When true, the rule only fires when all sub-items of a grouped order are in the target column. */
  require_all_group_items: boolean;
  recipient_roles: string[];
  recipient_users: string[];
}

export type FastActionButtonColor =
  | "blue"
  | "green"
  | "red"
  | "orange"
  | "yellow"
  | "purple"
  | "gray";

export interface FastActionButton {
  id: string;
  tenant_id: string;
  name: string;
  color: FastActionButtonColor;
  destination_column_id: string | null;
  show_in_columns: string[];
  /** @deprecated Use visibility_mode / visibility_roles / visibility_users */
  visible_to_roles: string[];
  notification_rule_id: string | null;
  /** Reprint button: asks what the problem was, tags the card Reprint and
   *  saves the problem in Production notes before moving it. */
  reprint?: boolean;
  enabled: boolean;
  position: number;
  created_at: string;
  /** New unified visibility: 'all' | 'roles' | 'individuals'. Defaults to 'all'. */
  visibility_mode: VisibilityMode;
  visibility_roles: string[];
  visibility_users: string[];
  /** Joined relation — present when queried with destination_column select. */
  destination_column?: { id: string; name: string; color: string | null } | null;
}

export interface JobNotification {
  id: string;
  tenant_id: string;
  order_id: string;
  type: NotificationType;
  channel: NotificationChannel;
  token: string;
  token_expires_at: string | null;
  status: NotificationStatus;
  staff_note: string | null;
  customer_response: CustomerResponse | null;
  customer_note: string | null;
  responded_at: string | null;
  created_by: string | null;
  created_at: string;
  /**
   * Frozen snapshot of the files sent for this approval round (see migration
   * 0076). Present on customer_approval rounds; lets the history show the exact
   * file the customer saw even after the live file is replaced.
   */
  approval_files?:
    | {
        file_name: string;
        mime_type: string | null;
        sku_key: string | null;
        storage_path: string | null;
        external_url: string | null;
      }[]
    | null;
  /** Specs + proof exactly as decided (lib/approval-lock.ts); null before 2026-12-28. */
  approval_lock?: import("@/lib/approval-lock").ApprovalLock | null;
}

/** Missing-info note with staff/creator metadata for the order detail tab. */
export interface MissingInfoNote extends JobNotification {
  creator_name: string | null;
  response_assets: Asset[];
}

/** Customer-approval note with staff/creator metadata for the order detail tab. */
export interface ApprovalNote extends JobNotification {
  creator_name: string | null;
  /** Reference images the customer attached when not approving (optional). */
  reference_files?: import("@/lib/customer-references").CustomerReferenceFile[];
  /** Print specs changed on the card since the customer approved this round. */
  changed_since_approval?: import("@/lib/approval-lock").ApprovalChange[];
}

/**
 * The shape of an automation_rules.config object when the rule represents a
 * customer-notification trigger (action = "notify").
 */
export interface NotifyRuleConfig {
  action: "notify";
  notify_type: NotificationType;
  /** Target column when the customer rejects or requests changes (approval only). */
  rejected_to_column?: string | null;
}

export interface NoteEntry {
  author: string;
  date: string;
  text: string;
  /**
   * Stable entry id. Optional: most stored entries have none and get a derived
   * id from author+date+text (see `noteEntriesWithIds` in lib/note-history.ts).
   * Stored only when the derived one would not be stable (legacy plain text,
   * missing date) or when a CRM re-sync rewrites the entry's text.
   */
  id?: string;
}

export interface OrderNote {
  id: string;
  tenant_id: string;
  order_id: string;
  created_by: string | null;
  creator_name: string | null;
  text: string;
  created_at: string;
}

export interface ActivityLog {
  id: string;
  tenant_id: string;
  order_id: string | null;
  actor: string | null;
  action: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface OrderTagSummary {
  id: string;
  name: string;
  color: string;
}

export interface OrderWithRelations extends Order {
  customer: Customer | null;
  tag?: OrderTagSummary | null;
}

export interface Designer {
  id: string;
  name: string;
  /** Active jobs (cards) in Start + In Progress columns. */
  load?: number;
  /** Total SKU line items across those active cards. */
  skuCount?: number;
}

export type ShippingRequestStatus =
  | "pending"
  | "payment_pending"
  | "client_responded";
export type ShippingPaymentStatus = "pending" | "succeeded" | "failed";
export type ShippingClientChoice = "pickup" | "delivery" | "uber" | "curri";
export type ShippingDimUnit = "in" | "cm";
export type ShippingWeightUnit = "lbs" | "kg";

export interface ShippingBox {
  length: number;
  width: number;
  height: number;
  weight: number;
  dimUnit: ShippingDimUnit;
  weightUnit: ShippingWeightUnit;
}

export interface ShippingDeliveryAddress {
  /** Recipient / customer name (editable on shipping portal). */
  name?: string;
  /** Recipient contact phone (editable on shipping portal). */
  phone?: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  country?: string;
  /** Residential delivery (default true). Affects FedEx surcharges. */
  residential?: boolean;
  /** Customer/own packaging vs FedEx box (default true → YOUR_PACKAGING). */
  usingOwnBox?: boolean;
}

export type ShippingRateProvider = "fedex" | "curri";

export interface FedExRateOption {
  serviceType: string;
  serviceName: string;
  totalCharge: number | null;
  /** Carrier quote before tenant markup (staff reference). */
  fedexBaseCharge?: number | null;
  currency: string;
  deliveryDate: string | null;
  transitDays: string | null;
  /** Defaults to FedEx when omitted (legacy rows). */
  provider?: ShippingRateProvider;
  /** Curri quote id — needed to book; expires in ~15 minutes. */
  quoteId?: string;
  /** Curri priority: rush | sameday | scheduled */
  priority?: string;
  /** Customer-owned FedEx account when they chose “FedEx with my account”. */
  clientAccountNumber?: string | null;
  /** Free Ground on a website order over $500 — shown as FREE, no payment. */
  freeShipping?: boolean;
  /** Bazaar pays this shipment (lib/shipping-covered.ts) — customer charged $0. */
  shippingCovered?: boolean;
  /** FedEx service to print when charges are billed to the customer account. */
  clientServiceType?: string | null;
  /** Customer sends their own shipping label (see lib/customer-own-label.ts). */
  ownLabel?: boolean;
  ownLabelFiles?: { name: string; path: string; assetId?: string | null }[];
  ownLabelNote?: string | null;
  feeComparison?: {
    rush?: number;
    sameday?: number;
    scheduled?: number;
  };
}

export interface FedExConfig {
  apiKey: string | null;
  secretKey: string | null;
  /** Ship API / printed labels. */
  accountNumber: string | null;
  /** Rate API / delivery quotes. Falls back to accountNumber when empty. */
  rateAccountNumber: string | null;
  sandbox: boolean;
  shipper: {
    street: string;
    city: string;
    state: string;
    zip: string;
    country: string;
  };
  shipperContactName: string | null;
  shipperPhone: string | null;
  pickupHoursNote: string;
}

export type FedExShipmentStatus = "pending" | "created" | "failed";

export interface ShippingSettings {
  tenant_id: string;
  fedex_api_key: string | null;
  fedex_secret_key: string | null;
  fedex_account_number: string | null;
  /** Rate quotes; labels use fedex_account_number. */
  fedex_rate_account_number: string | null;
  fedex_sandbox: boolean;
  shipper_street: string | null;
  shipper_city: string | null;
  shipper_state: string | null;
  shipper_zip: string | null;
  shipper_country: string | null;
  shipper_contact_name: string | null;
  shipper_phone: string | null;
  pickup_hours_note: string | null;
  /** Methods shown on the client shipping portal. */
  offer_pickup: boolean;
  offer_fedex: boolean;
  offer_uber: boolean;
  offer_curri: boolean;
  payment_enabled: boolean;
  stripe_publishable_key: string | null;
  stripe_secret_key: string | null;
  stripe_webhook_secret: string | null;
  markup_fixed_cents: number;
  markup_percent: number;
  updated_at: string;
}

export interface MaskedSecret {
  set: boolean;
  preview: string | null;
}

/**
 * Which Drive folder URL is saved on Artwork (GDrive link).
 * Layout is job folder + production subfolder; `customer` and `order` both
 * point at the job folder (`0269_Customer Name_1`).
 */
export type GdriveLinkTarget = "customer" | "order" | "final";

export interface GdriveSettings {
  tenant_id: string;
  enabled: boolean;
  client_email: string | null;
  private_key: string | null;
  /** Parent folder (or Shared Drive id) where customer folders are created. */
  root_folder_id: string | null;
  /**
   * Parent for Final production folders. When set, `{code}_{Customer}_Y_FinalProd`
   * is created here instead of inside the job folder.
   */
  final_root_folder_id: string | null;
  /** Shared Drive id for API corpora (often same as root_folder_id). */
  shared_drive_id: string | null;
  final_folder_name: string;
  link_target: GdriveLinkTarget;
  open_on_create: boolean;
  updated_at: string;
}

export interface GdriveSettingsPublic {
  tenant_id: string;
  enabled: boolean;
  client_email: string | null;
  private_key: MaskedSecret;
  root_folder_id: string | null;
  final_root_folder_id: string | null;
  shared_drive_id: string | null;
  final_folder_name: string;
  link_target: GdriveLinkTarget;
  open_on_create: boolean;
  updated_at: string;
  configured: boolean;
}

export type {
  ShippingPickupLocation,
  ShippingPickupLocationDraft,
  StaffPickupLocation,
} from "@/lib/pickup-locations";

export interface ShippingSettingsPublic {
  tenant_id: string;
  fedex_api_key: MaskedSecret;
  fedex_secret_key: MaskedSecret;
  fedex_account_number: string | null;
  fedex_rate_account_number: string | null;
  fedex_sandbox: boolean;
  shipper_street: string | null;
  shipper_city: string | null;
  shipper_state: string | null;
  shipper_zip: string | null;
  shipper_country: string | null;
  shipper_contact_name: string | null;
  shipper_phone: string | null;
  pickup_hours_note: string | null;
  pickup_locations: ShippingPickupLocation[];
  offer_pickup: boolean;
  offer_fedex: boolean;
  offer_uber: boolean;
  offer_curri: boolean;
  payment_enabled: boolean;
  stripe_publishable_key: string | null;
  stripe_secret_key: MaskedSecret;
  stripe_webhook_secret: MaskedSecret;
  markup_fixed_cents: number;
  markup_percent: number;
  updated_at: string;
  fedex_configured: boolean;
  stripe_configured: boolean;
}

export interface ShippingRequest {
  id: string;
  tenant_id: string;
  order_id: string;
  token: string;
  boxes: ShippingBox[];
  status: ShippingRequestStatus;
  client_choice: ShippingClientChoice | null;
  fedex_selection: FedExRateOption | null;
  delivery_address: ShippingDeliveryAddress | null;
  delivery_notes: string | null;
  staff_notes: string | null;
  checkout_session_id: string | null;
  payment_intent_id: string | null;
  payment_status: ShippingPaymentStatus | null;
  payment_amount: number | null;
  payment_currency: string | null;
  fedex_tracking_number: string | null;
  fedex_label_storage_path: string | null;
  fedex_shipment_status: FedExShipmentStatus | null;
  fedex_label_error: string | null;
  fedex_shipped_at: string | null;
  sent_at: string | null;
  responded_at: string | null;
  expires_at: string | null;
  created_at: string;
}

