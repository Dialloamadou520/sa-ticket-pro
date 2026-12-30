import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import {
  createDexpayCheckout,
  createDexpayPaymentAttempt,
  isDexpayConfigured,
  normalizeSenegalPhone,
  toDexpayOperator,
} from "@/lib/payments/dexpay";
import { getEventBySlug } from "@/lib/data/events";
import { getServiceFeePercent } from "@/lib/data/settings";
import {
  feeForUnitPrice,
  resolveFeePayer,
  resolveFeePercent,
} from "@/lib/payments/commission";
import { discountFor, findPromoCode } from "@/lib/payments/promo";
import { isEventPast } from "@/lib/format";
import { SITE } from "@/lib/constants";
import { clientIp, hitRateLimit, RATE_LIMITS, tooManyRequests } from "@/lib/rate-limit";
import type { FeePayer, PaymentProvider, TicketType } from "@/lib/types";

interface Body {
  eventSlug: string;
  quantity: number;
  ticketType: TicketType;
  holderName: string;
  provider: PaymentProvider;
  phone?: string;
  tierId?: string;
  promoCode?: string;
}

export async function POST(request: NextRequest) {
  const limit = await hitRateLimit(RATE_LIMITS.paymentInitiate, clientIp(request.headers));
  if (!limit.allowed) return tooManyRequests(limit.retryAfter);

  const body = (await request.json()) as Body;
  const event = await getEventBySlug(body.eventSlug);
  if (!event) {
    return NextResponse.json({ error: "Événement introuvable." }, { status: 404 });
  }

  if (isEventPast(event)) {
    return NextResponse.json(
      { error: "Cet événement est terminé. La vente de tickets est clôturée." },
      { status: 400 }
    );
  }

  const quantity = Math.max(1, Math.min(10, Number(body.quantity) || 1));

  // Catégorie de ticket choisie (Standard/VIP/…) : le prix fait foi côté
  // serveur. À défaut de catégorie, on retombe sur le prix unique de l'événement.
  let unitPrice = event.price;
  let tierId: string | null = null;
  let tierName: string | null = null;
  let tierFeePercent: number | null = null;
  let tierFeePayer: FeePayer | null = null;
  if (!body.tierId && (event.tiers?.length ?? 0) > 0) {
    return NextResponse.json(
      { error: "Choisissez une catégorie de ticket." },
      { status: 400 }
    );
  }

  // Parallélise les lectures indépendantes (catégorie, frais global, promo,
  // session utilisateur) pour éviter plusieurs allers-retours séquentiels.
  const admin = isSupabaseConfigured ? createAdminClient() : null;
  const [tierLookup, globalFeePercent, promo, authResult] = await Promise.all([
    body.tierId && admin
      ? admin
          .from("ticket_tiers")
          .select("id, name, price, event_id, fee_percent, fee_payer")
          .eq("id", body.tierId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    getServiceFeePercent(),
    body.promoCode && isSupabaseConfigured
      ? findPromoCode(body.promoCode, event.id)
      : Promise.resolve(null),
    isSupabaseConfigured
      ? createClient().then((s) => s.auth.getUser())
      : Promise.resolve({ data: { user: null } }),
  ]);

  if (body.tierId && isSupabaseConfigured) {
    const tier = tierLookup.data;
    if (!tier || tier.event_id !== event.id) {
      return NextResponse.json(
        { error: "Catégorie de ticket invalide." },
        { status: 400 }
      );
    }
    unitPrice = tier.price;
    tierId = tier.id;
    tierName = tier.name;
    tierFeePercent = tier.fee_percent ?? null;
    tierFeePayer = tier.fee_payer ?? null;
  }
  // `amount` = revenu de base (revient à l'organisateur). Le pourcentage des
  // frais vient de la catégorie de ticket, sinon de l'événement, sinon du
  // réglage global. Selon la catégorie (ou à défaut l'événement), ces frais sont
  // ajoutés au montant débité (acheteur) ou retenus plus tard sur les revenus de
  // l'organisateur.
  const feePercent = resolveFeePercent(
    tierFeePercent,
    event.fee_percent,
    globalFeePercent,
  );
  const feePaidBy = resolveFeePayer(tierFeePayer, event.fee_payer);
  const subtotal = unitPrice * quantity;
  const serviceFee = feeForUnitPrice(unitPrice, feePercent) * quantity;

  // Code collaborateur/ambassadeur : sert au suivi des ventes, et peut porter
  // une réduction (déduite du revenu organisateur, jamais des frais).
  let promoId: string | null = null;
  let promoLabel: string | null = null;
  let discount = 0;
  if (body.promoCode && isSupabaseConfigured) {
    if (!promo) {
      return NextResponse.json({ error: "Code promo invalide." }, { status: 400 });
    }
    promoId = promo.id;
    promoLabel = promo.code;
    discount = discountFor(promo, subtotal, quantity);
  }

  const amount = subtotal - discount;
  const chargeAmount = amount + (feePaidBy === "buyer" ? serviceFee : 0);

  // ---- Mode démo : aucun backend configuré -----------------------------------
  if (!isSupabaseConfigured || !admin) {
    const params = new URLSearchParams({
      demo: "1",
      event: event.slug,
      qty: String(quantity),
      name: body.holderName || "Invité",
    });
    return NextResponse.json({
      redirect: `/paiement/confirmation?${params.toString()}`,
    });
  }

  // ---- Mode réel -------------------------------------------------------------
  const user = authResult.data.user;
  const buyerEmail = user?.email ?? null;
  const buyerPhone = normalizeSenegalPhone(body.phone ?? "");

  const { data: payment, error } = await admin
    .from("payments")
    .insert({
      user_id: user?.id ?? null,
      guest_email: null,
      guest_name: user ? null : body.holderName,
      event_id: event.id,
      amount,
      service_fee: serviceFee,
      fee_paid_by: feePaidBy,
      currency: SITE.currency,
      provider: body.provider,
      status: "pending",
      quantity,
      ticket_type: body.ticketType,
      tier_id: tierId,
      tier_name: tierName,
      promo_code_id: promoId,
      promo_code: promoLabel,
      discount,
      ...(buyerPhone ? { customer_phone: `+221${buyerPhone}` } : {}),
    })
    .select()
    .single();

  if (error || !payment) {
    return NextResponse.json(
      { error: "Impossible de créer le paiement." },
      { status: 500 }
    );
  }

  // Rien à débiter (événement gratuit ou code promo à 100 %) : tickets immédiats.
  if (chargeAmount === 0) {
    const tickets = Array.from({ length: quantity }).map(() => ({
      event_id: event.id,
      user_id: user?.id ?? null,
      payment_id: payment.id,
      ticket_type: body.ticketType,
      tier_id: tierId,
      tier_name: tierName,
      price: 0,
      holder_name: body.holderName,
      holder_email: buyerEmail || null,
    }));
    await admin.from("tickets").insert(tickets);
    await admin.from("payments").update({ status: "paid" }).eq("id", payment.id);
    return NextResponse.json({
      redirect: `/paiement/confirmation?ref=${payment.id}`,
    });
  }

  if (!isDexpayConfigured()) {
    return NextResponse.json(
      {
        error:
          "Paiement mobile non configuré. Ajoutez DEXPAY_PUBLIC_KEY dans les variables d'environnement.",
      },
      { status: 503 }
    );
  }

  const operator = toDexpayOperator(body.provider);
  const phone = normalizeSenegalPhone(body.phone ?? "");
  if (operator && !phone) {
    await admin.from("payments").update({ status: "failed" }).eq("id", payment.id);
    return NextResponse.json(
      { error: "Numéro de téléphone valide requis (9 chiffres)." },
      { status: 400 }
    );
  }

  try {
    const result = await createDexpayCheckout({
      amount: chargeAmount,
      currency: SITE.currency,
      reference: payment.id,
      itemName: `${quantity} ticket(s) — ${event.title}`,
      countryISO: "SN",
      customerName: body.holderName,
      customerEmail: buyerEmail || undefined,
      customerPhone: phone ?? body.phone,
      webhookUrl: `${SITE.url}/api/payments/webhook`,
      successUrl: `${SITE.url}/paiement/confirmation?ref=${payment.id}`,
      failureUrl: `${SITE.url}/evenements/${event.slug}/achat?echec=1`,
      metadata: { provider: body.provider, event_id: event.id },
    });

    // Paiement intégré (sans page DexPay) : on enregistre provider_reference et
    // on déclenche la tentative opérateur en parallèle pour gagner un aller-retour.
    const saveRef = admin
      .from("payments")
      .update({ provider_reference: result.providerReference })
      .eq("id", payment.id);

    if (operator && phone) {
      const [, attempt] = await Promise.all([
        saveRef,
        createDexpayPaymentAttempt({
          reference: payment.id,
          operator,
          customerName: body.holderName,
          customerPhone: phone,
        }).catch(() => null),
      ]);
      if (attempt) {
        return NextResponse.json({
          mode: "integrated",
          provider: body.provider,
          paymentId: payment.id,
          cashoutUrl: attempt.cashoutUrl,
          confirmUrl: `/paiement/confirmation?ref=${payment.id}`,
        });
      }
      // Repli : page de paiement hébergée DexPay.
      return NextResponse.json({ redirect: result.paymentUrl });
    }

    await saveRef;
    return NextResponse.json({ redirect: result.paymentUrl });
  } catch (e) {
    await admin.from("payments").update({ status: "failed" }).eq("id", payment.id);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Erreur de paiement." },
      { status: 502 }
    );
  }
}
