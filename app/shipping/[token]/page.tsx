import { Package } from "lucide-react";
import {
  PortalFooterText,
  PoweredByFooter,
} from "@/components/portal/powered-by-footer";
import {
  boardThumbnailsByOrder,
  type OrderAssetPreviewRow,
} from "@/lib/board-card-previews";
import { parseCardImageRef, preferCardImage } from "@/lib/card-image";
import { normalizeSkus } from "@/lib/skus";
import {
  assembleSkuMainPictures,
  type SkuMainPicture,
} from "@/lib/sku-main-pictures";
import { buildRespondOrderRows } from "@/lib/respond-order";
import { defaultDeliveryAddress } from "@/lib/shipping-address";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  ShippingPortalClient,
  type ShippingPortalData,
} from "@/components/shipping/shipping-portal-client";
import {
  PORTAL_PRODUCT_NAME,
} from "@/lib/portal-branding";
import type {
  FedExRateOption,
  ShippingBox,
  ShippingClientChoice,
  ShippingDeliveryAddress,
} from "@/lib/types";
import { pickupCodeFromSpecs } from "@/lib/pickup-code";
import { orderHasShippingCovered } from "@/lib/shipping-covered";
import { websiteShipToForOrder } from "@/lib/website-ship-to";

interface ShippingRpcRow {
  shipping_request_id: string;
  status: string;
  boxes: ShippingBox[] | null;
  client_choice: ShippingClientChoice | null;
  fedex_selection: FedExRateOption | null;
  delivery_address: ShippingDeliveryAddress | null;
  delivery_notes: string | null;
  expires_at: string | null;
  responded_at: string | null;
  order_id: string;
  order_title: string;
  order_fields: Record<string, unknown> | null;
  tenant_name: string;
  tenant_id: string;
  payment_enabled: boolean;
  payment_status: string | null;
  payment_amount: number | null;
  payment_currency: string | null;
  shipper_street: string | null;
  shipper_city: string | null;
  shipper_state: string | null;
  shipper_zip: string | null;
  shipper_country: string | null;
  pickup_hours_note: string | null;
  offer_pickup: boolean | null;
  offer_fedex: boolean | null;
  offer_uber: boolean | null;
  offer_curri: boolean | null;
}

function productFromFields(fields: Record<string, unknown> | null): string {
  if (!fields) return "";
  const product = fields["Product"] ?? fields["product"];
  return product ? String(product) : "";
}

function pickupLinesFromRow(row: ShippingRpcRow): string[] {
  const street = row.shipper_street?.trim() || "306 Boyd St";
  const city = row.shipper_city?.trim() || "Los Angeles";
  const state = row.shipper_state?.trim() || "CA";
  const zip = row.shipper_zip?.trim() || "90013";
  const hours =
    row.pickup_hours_note?.trim() ||
    "Available for pickup: Mon–Fri 9:30 AM – 5:30 PM, Sat until 4:00 PM";
  return [street, `${city}, ${state} ${zip}`, hours];
}

/** SKU main pictures (first gallery image per SKU) plus board-card fallback. */
async function artworkForOrder(orderId: string): Promise<{
  skuPictures: SkuMainPicture[];
  mainImageUrl: string | null;
  pickupCode: string | null;
}> {
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return { skuPictures: [], mainImageUrl: null, pickupCode: null };
  }

  const [skuImagesRes, assetsRes, orderRes] = await Promise.all([
    admin
      .from("order_sku_images")
      .select(
        "id, order_id, sku_id, storage_path, file_name, mime_type, position, created_at"
      )
      .eq("order_id", orderId)
      .order("position", { ascending: true })
      .order("created_at", { ascending: true }),
    admin
      .from("assets")
      .select("id, order_id, storage_path, external_url, file_name, mime_type, created_at")
      .eq("order_id", orderId)
      .order("created_at", { ascending: true }),
    admin.from("orders").select("specs").eq("id", orderId).maybeSingle(),
  ]);

  const skuRows = (skuImagesRes.data ?? []) as {
    id: string;
    sku_id: string;
    storage_path: string | null;
  }[];
  const paths = [
    ...new Set(
      skuRows
        .map((r) => r.storage_path?.trim())
        .filter((p): p is string => Boolean(p))
    ),
  ];
  const signedMap = new Map<string, string>();
  if (paths.length > 0) {
    const { data: signed } = await admin.storage
      .from("order-assets")
      .createSignedUrls(paths, 3600);
    for (const s of (signed ?? []) as { path: string | null; signedUrl: string }[]) {
      if (s.path && s.signedUrl) signedMap.set(s.path, s.signedUrl);
    }
  }

  const skuPictures = assembleSkuMainPictures({
    skus: normalizeSkus(
      (orderRes.data?.specs as { skus?: unknown } | null)?.skus
    ),
    imageRows: skuRows,
    urlByPath: signedMap,
  });

  const skuRowsForThumbs: OrderAssetPreviewRow[] = (skuImagesRes.data ?? []).map(
    (r) => ({
      id: r.id as string,
      source: "sku_image" as const,
      order_id: r.order_id as string,
      storage_path: r.storage_path as string | null,
      external_url: null,
      file_name: r.file_name as string,
      mime_type: r.mime_type as string | null,
      created_at: r.created_at as string,
    })
  );
  const assetRows = (assetsRes.data ?? []).map((r) => ({
    ...(r as OrderAssetPreviewRow),
    id: r.id as string,
    source: "asset" as const,
  }));
  const byOrder = await boardThumbnailsByOrder(
    [...skuRowsForThumbs, ...assetRows],
    async (signPaths) => {
      const { data: signed } = await admin.storage
        .from("order-assets")
        .createSignedUrls(signPaths, 3600);
      return new Map(
        ((signed ?? []) as { path: string | null; signedUrl: string }[])
          .filter((s) => s.path && s.signedUrl)
          .map((s) => [s.path as string, s.signedUrl])
      );
    }
  );
  const preferred = preferCardImage(
    byOrder[orderId] ?? [],
    parseCardImageRef(orderRes.data?.specs)
  );
  return {
    skuPictures,
    mainImageUrl: skuPictures[0]?.url ?? preferred[0]?.url ?? null,
    pickupCode: pickupCodeFromSpecs(
      orderRes.data?.specs as Record<string, unknown> | null | undefined
    ),
  };
}

/** Fallback contact from the order's linked customer row. */
async function customerFallbacksForOrder(
  orderId: string
): Promise<{ name: string; phone: string }> {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("orders")
      .select("customer:customers(name, phone)")
      .eq("id", orderId)
      .maybeSingle();
    const customer = data?.customer as
      | { name?: string | null; phone?: string | null }
      | { name?: string | null; phone?: string | null }[]
      | null;
    const row = Array.isArray(customer) ? customer[0] : customer;
    return {
      name: row?.name?.trim() ?? "",
      phone: row?.phone?.trim() ?? "",
    };
  } catch {
    return { name: "", phone: "" };
  }
}

async function clientLabelReadyForRequest(requestId: string): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("shipping_requests")
      .select("fedex_shipment_status, fedex_label_storage_path")
      .eq("id", requestId)
      .maybeSingle();
    return (
      data?.fedex_shipment_status === "created" &&
      Boolean(data.fedex_label_storage_path)
    );
  } catch {
    return false;
  }
}

function PortalShell({
  orderTitle,
  children,
  footer,
}: {
  orderTitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-[#f8fafc] px-4 py-8">
      <div className="mx-auto w-full max-w-[720px] overflow-hidden rounded-xl border border-[#e2e8f0] bg-white shadow-sm">
        <div className="flex items-center justify-between bg-[#1a1f2e] px-4 py-3 text-white">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/15">
              <Package className="h-4 w-4" />
            </span>
            <span className="text-sm font-semibold tracking-wide">
              {PORTAL_PRODUCT_NAME}
            </span>
          </div>
          {orderTitle ? (
            <span className="text-sm text-white/90">
              Order <strong className="font-bold text-white">{orderTitle}</strong>
            </span>
          ) : null}
        </div>
        <div className="p-6">{children}</div>
        {footer ? (
          <div className="border-t border-slate-100 px-6 py-4 text-center text-xs text-slate-400">
            {footer}
          </div>
        ) : null}
      </div>
      {footer ? null : <PoweredByFooter />}
    </div>
  );
}

export default async function ShippingPortalPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ payment?: string; session_id?: string }>;
}) {
  const { token } = await params;
  const query = await searchParams;
  const supabase = await createClient();
  const { data, error: rpcError } = await supabase.rpc(
    "get_shipping_request_by_token",
    { p_token: token }
  );

  const row = (data as ShippingRpcRow[] | null)?.[0] ?? null;

  if (rpcError || !row) {
    return (
      <PortalShell>
        <div className="text-center">
          <h1 className="text-lg font-semibold text-slate-800">
            Link not found
          </h1>
          <p className="mt-2 text-sm text-slate-500">
            This link is invalid or no longer available.
          </p>
        </div>
      </PortalShell>
    );
  }

  const expiredWarning =
    row.expires_at != null &&
    new Date(row.expires_at).getTime() < Date.now() &&
    row.status !== "client_responded";

  const paymentReturnSessionId =
    query.payment === "success" && query.session_id
      ? query.session_id
      : null;

  const [artwork, customerFallbacks, clientLabelReady, shippingCovered, websiteShipTo] = await Promise.all([
    artworkForOrder(row.order_id),
    customerFallbacksForOrder(row.order_id),
    clientLabelReadyForRequest(row.shipping_request_id),
    orderHasShippingCovered(createAdminClient(), row.order_id),
    row.delivery_address ? Promise.resolve(null) : websiteShipToForOrder(createAdminClient(), row.order_id),
  ]);

  const orderDetailRows = buildRespondOrderRows(
    null,
    row.order_fields ?? {},
    {}
  ).map((r) => ({ label: r.label, value: r.value }));

  const portalData: ShippingPortalData = {
    token,
    status: row.status,
    boxes: Array.isArray(row.boxes) ? row.boxes : [],
    clientChoice: row.client_choice,
    fedexSelection: row.fedex_selection,
    deliveryAddress: defaultDeliveryAddress(
      row.order_fields,
      row.delivery_address ?? websiteShipTo,
      customerFallbacks
    ),
    deliveryNotes: row.delivery_notes ?? "",
    expiresAt: row.expires_at,
    orderTitle: row.order_title,
    productLabel: productFromFields(row.order_fields),
    orderDetailRows,
    tenantName: row.tenant_name,
    expiredWarning,
    paymentEnabled: Boolean(row.payment_enabled),
    pickupLines: pickupLinesFromRow(row),
    // Shown once the customer picks pickup; staff ask for it in the Pickup window.
    pickupCode: artwork.pickupCode ?? null,
    offerPickup: row.offer_pickup !== false,
    offerFedex: row.offer_fedex !== false,
    offerUber: row.offer_uber !== false,
    offerCurri: Boolean(row.offer_curri),
    paymentReturnSessionId,
    paymentCancelled: query.payment === "cancelled",
    clientLabelReady,
    mainImageUrl: artwork.mainImageUrl,
    skuArtworks: artwork.skuPictures,
    shippingCovered,
  };

  return (
    <PortalShell
      orderTitle={row.order_title}
      footer={<PortalFooterText />}
    >
      <ShippingPortalClient data={portalData} />
    </PortalShell>
  );
}
