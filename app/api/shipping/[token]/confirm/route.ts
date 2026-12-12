import { after, NextResponse } from "next/server";
import { sendPickupCodeAfterPortalChoice } from "@/lib/pickup-code-portal-notify";
import { createAdminClient } from "@/lib/supabase/admin";
import { ensureFedExLabel } from "@/lib/fedex-label";
import {
  clientFedExSelection,
  isClientFedExSelection,
} from "@/lib/client-fedex";
import { completeShippingResponse } from "@/lib/shipping-confirm";
import { isFreeGroundEligibleRate, orderHasFreeGround } from "@/lib/free-ground";
import { orderHasShippingCovered, shippingCoveredSelection } from "@/lib/shipping-covered";
import { normalizeDeliveryAddress } from "@/lib/shipping-address";
import { dollarsToCents } from "@/lib/shipping-markup";
import {
  isShippingChoiceOffered,
  isStripeConfiguredFromSettings,
  loadShippingSettings,
} from "@/lib/shipping-settings";
import {
  checkoutSessionPaid,
  retrieveCheckoutSession,
} from "@/lib/stripe-shipping";
import type {
  FedExRateOption,
  ShippingClientChoice,
  ShippingDeliveryAddress,
} from "@/lib/types";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  if (!token) {
    return NextResponse.json({ error: "Token required" }, { status: 422 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    choice?: ShippingClientChoice;
    fedexSelection?: FedExRateOption | null;
    deliveryAddress?: ShippingDeliveryAddress | null;
    deliveryNotes?: string | null;
    checkoutSessionId?: string | null;
  };

  if (
    body.choice !== "pickup" &&
    body.choice !== "delivery" &&
    body.choice !== "uber" &&
    body.choice !== "curri"
  ) {
    return NextResponse.json(
      {
        error: "choice must be 'pickup', 'delivery', 'uber', or 'curri'",
      },
      { status: 422 }
    );
  }

  const admin = createAdminClient();
  const { data: shipReq, error: findError } = await admin
    .from("shipping_requests")
    .select("id, status, tenant_id, order_id")
    .eq("token", token)
    .maybeSingle();

  if (findError || !shipReq) {
    return NextResponse.json({ error: "Shipping link not found" }, { status: 404 });
  }

  const settings = await loadShippingSettings(admin, shipReq.tenant_id);
  if (!isShippingChoiceOffered(settings, body.choice)) {
    return NextResponse.json(
      { error: "That shipping option is not available." },
      { status: 403 }
    );
  }
  // Free Ground (website order over $500): verified here from the order card,
  // never trusted from the browser. Ground then books at $0 with no payment.
  const freeGround =
    body.choice === "delivery" &&
    isFreeGroundEligibleRate(body.fedexSelection) &&
    (await orderHasFreeGround(admin, shipReq.order_id));
  if (freeGround && body.fedexSelection) {
    body.fedexSelection = { ...body.fedexSelection, totalCharge: 0, freeShipping: true };
  }
  // "Shipping on us" (lib/shipping-covered): read from the order card, never
  // trusted from the browser. The customer only gives an address; staff pick
  // the FedEx service on the card, so nothing is charged or booked here.
  const shippingCovered =
    body.choice === "delivery" &&
    !isClientFedExSelection(body.fedexSelection) &&
    (await orderHasShippingCovered(admin, shipReq.order_id));
  if (shippingCovered) {
    body.fedexSelection = shippingCoveredSelection();
  }
  const paymentRequired =
    !freeGround &&
    !shippingCovered &&
    (body.choice === "delivery" || body.choice === "curri") &&
    Boolean(body.fedexSelection?.serviceType) &&
    !isClientFedExSelection(body.fedexSelection) &&
    (settings?.payment_enabled ?? false);

  if (body.choice === "delivery" || body.choice === "curri") {
    const hasRate = Boolean(body.fedexSelection?.serviceType);
    const clientFedex = isClientFedExSelection(body.fedexSelection);
    // Unquoted delivery is allowed when staff did not enter box sizes —
    // customer submits an address and the shop follows up with a quote.
    if (!hasRate && body.choice === "curri") {
      return NextResponse.json(
        { error: "Select a Curri delivery option." },
        { status: 422 }
      );
    }
    if (clientFedex) {
      try {
        body.fedexSelection = clientFedExSelection(
          body.fedexSelection?.clientAccountNumber ?? "",
          body.fedexSelection?.clientServiceType ?? undefined
        );
      } catch (err) {
        return NextResponse.json(
          {
            error:
              err instanceof Error
                ? err.message
                : "Enter a valid FedEx account number (8–12 digits).",
          },
          { status: 422 }
        );
      }
    }
    if (
      hasRate &&
      body.choice === "curri" &&
      body.fedexSelection?.provider != null &&
      body.fedexSelection.provider !== "curri"
    ) {
      return NextResponse.json(
        { error: "Select a Curri delivery option." },
        { status: 422 }
      );
    }
    const addr = body.deliveryAddress;
    if (
      !addr?.name?.trim() ||
      !addr?.phone?.trim() ||
      !addr?.street?.trim() ||
      !addr?.city?.trim() ||
      !addr?.state?.trim() ||
      !addr?.zip?.trim()
    ) {
      return NextResponse.json(
        {
          error:
            "Customer name, contact number, and delivery address are required.",
        },
        { status: 422 }
      );
    }
  }

  if (body.choice === "uber") {
    const addr = body.deliveryAddress;
    if (
      !addr?.name?.trim() ||
      !addr?.phone?.trim() ||
      !addr?.street?.trim() ||
      !addr?.city?.trim() ||
      !addr?.state?.trim() ||
      !addr?.zip?.trim()
    ) {
      return NextResponse.json(
        {
          error:
            "Customer name, contact number, and delivery address are required.",
        },
        { status: 422 }
      );
    }
  }

  let checkoutSessionId = body.checkoutSessionId?.trim() || null;
  let paymentIntentId: string | null = null;
  let paymentAmount: number | null = null;
  let paymentCurrency = "usd";

  if (paymentRequired) {
    if (!checkoutSessionId) {
      return NextResponse.json(
        { error: "Payment is required before confirming delivery." },
        { status: 402 }
      );
    }
    if (!isStripeConfiguredFromSettings(settings)) {
      return NextResponse.json(
        { error: "Stripe is not configured for this shop." },
        { status: 503 }
      );
    }

    try {
      const session = await retrieveCheckoutSession(settings, checkoutSessionId);
      if (session.metadata?.token !== token) {
        return NextResponse.json({ error: "Invalid payment session" }, { status: 400 });
      }
      if (!checkoutSessionPaid(session)) {
        return NextResponse.json(
          { error: "Payment not completed" },
          { status: 402 }
        );
      }
      // Book exactly what was paid for: the server-priced selection stored on
      // the session at checkout, never the one in this request body.
      const paidSelection = session.metadata?.fedexSelection
        ? (JSON.parse(session.metadata.fedexSelection) as FedExRateOption)
        : null;
      if (
        !paidSelection?.serviceType ||
        paidSelection.totalCharge == null ||
        dollarsToCents(paidSelection.totalCharge) !== session.amount_total
      ) {
        return NextResponse.json({ error: "Invalid payment session" }, { status: 400 });
      }
      body.fedexSelection = paidSelection;
      paymentIntentId =
        typeof session.payment_intent === "string"
          ? session.payment_intent
          : session.payment_intent?.id ?? null;
      paymentAmount = session.amount_total ?? null;
      paymentCurrency = session.currency ?? "usd";
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to verify payment";
      return NextResponse.json({ error: message }, { status: 402 });
    }
  } else if (
    (body.choice === "delivery" || body.choice === "curri") &&
    body.fedexSelection?.totalCharge != null
  ) {
    paymentAmount = dollarsToCents(body.fedexSelection.totalCharge);
  }

  const deliveryAddress =
    (body.choice === "delivery" ||
      body.choice === "uber" ||
      body.choice === "curri") &&
    body.deliveryAddress
      ? normalizeDeliveryAddress(body.deliveryAddress)
      : null;

  const deliveryNotes =
    body.choice === "uber" || body.choice === "curri"
      ? body.deliveryNotes?.trim() || null
      : null;

  const result = await completeShippingResponse(admin, token, {
    choice: body.choice,
    fedexSelection:
      body.choice === "delivery" || body.choice === "curri"
        ? (body.fedexSelection ?? null)
        : null,
    deliveryAddress,
    deliveryNotes,
    checkoutSessionId,
    paymentIntentId,
    paymentStatus: paymentRequired ? "succeeded" : null,
    paymentAmount,
    paymentCurrency,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  // Self pickup: text + email the pickup code so the customer has it at the
  // counter (staff ask for it in the Pickup window).
  if (body.choice === "pickup") {
    after(async () => {
      await sendPickupCodeAfterPortalChoice(admin, token);
    });
  }

  const isFedExDelivery =
    body.choice === "delivery" &&
    body.fedexSelection?.provider !== "curri" &&
    Boolean(body.fedexSelection?.serviceType);

  let labelResult: Awaited<ReturnType<typeof ensureFedExLabel>> | null = null;
  if (isFedExDelivery) {
    // Failures are stored on the shipping request; the customer choice remains saved.
    labelResult = await ensureFedExLabel(admin, result.shippingRequestId);
  }

  return NextResponse.json({
    ok: true,
    labelReady:
      labelResult?.ok === true && Boolean(labelResult.storagePath),
    labelError:
      labelResult && !labelResult.ok ? labelResult.error : null,
    trackingNumber:
      labelResult?.ok === true ? labelResult.trackingNumber : null,
  });
}
