"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Minus, Plus, Loader2, ShieldCheck, Tag, X } from "lucide-react";
import { toast } from "sonner";
import { Input, Label } from "@/components/ui/input";
import { Button, LinkButton } from "@/components/ui/button";
import { formatPrice } from "@/lib/format";
import {
  DEFAULT_FEE_PERCENT,
  feeForUnitPrice,
  resolveFeePayer,
  resolveFeePercent,
} from "@/lib/payments/commission";
import { discountFor } from "@/lib/payments/promo-discount";
import { getTierTheme } from "@/lib/tier-theme";
import { PAYMENT_PROVIDERS } from "@/lib/constants";
import { ProviderLogo } from "@/components/payments/provider-logo";
import { pickDesign, type TicketDesignMap } from "@/lib/tickets/ticket-design";
import type { DiscountType, Event, PaymentProvider } from "@/lib/types";

interface Pending {
  provider: PaymentProvider;
  paymentId: string;
  cashoutUrl: string | null;
  confirmUrl: string;
}

interface PromoResult {
  code: string;
  ownerName: string;
  discountType: DiscountType;
  discountValue: number;
}

/** Valide un code promo côté serveur ; `error` si le code n'est pas utilisable. */
async function lookupPromo(
  code: string,
  slug: string,
): Promise<{ promo?: PromoResult; error?: string }> {
  const invalid = "Code invalide pour cet événement.";
  try {
    const res = await fetch(
      `/api/promo/validate?code=${encodeURIComponent(code)}&event=${encodeURIComponent(slug)}`,
      { cache: "no-store" },
    );
    if (res.status === 429) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return { error: data.error ?? "Trop de tentatives. Réessayez plus tard." };
    }
    if (!res.ok) return { error: invalid };
    return { promo: (await res.json()) as PromoResult };
  } catch {
    return { error: invalid };
  }
}

export function PurchaseForm({
  event,
  feePercent = DEFAULT_FEE_PERCENT,
  designs,
}: {
  event: Event;
  feePercent?: number;
  designs?: TicketDesignMap;
}) {
  const router = useRouter();
  const tiers = event.tiers ?? [];
  const [quantity, setQuantity] = useState(1);
  const [provider, setProvider] = useState<PaymentProvider>("wave");
  const [loading, setLoading] = useState(false);
  const [checkingNow, setCheckingNow] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [tierId, setTierId] = useState<string>(tiers[0]?.id ?? "");
  const [promoInput, setPromoInput] = useState("");
  const [promo, setPromo] = useState<PromoResult | null>(null);
  const [promoLoading, setPromoLoading] = useState(false);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightRef = useRef(false);
  const selectedTier = tiers.find((t) => t.id === tierId) ?? null;
  const selectedDesign = selectedTier ? pickDesign(designs, selectedTier.name) : undefined;
  const unitPrice = selectedTier ? selectedTier.price : event.price;
  const isFree = unitPrice <= 0;
  // Frais à la charge de l'organisateur : l'acheteur paie le prix affiché.
  const unitFee =
    resolveFeePayer(selectedTier?.fee_payer, event.fee_payer) === "organizer"
      ? 0
      : feeForUnitPrice(
          unitPrice,
          resolveFeePercent(
            selectedTier?.fee_percent,
            event.fee_percent,
            feePercent,
          ),
        );
  const subtotal = unitPrice * quantity;
  const fee = unitFee * quantity;
  // La réduction suit le sous-total : elle se recalcule quand la quantité ou la
  // catégorie change. Le serveur la revalide au paiement.
  const discount = promo
    ? discountFor(
        { discount_type: promo.discountType, discount_value: promo.discountValue },
        subtotal,
        quantity,
      )
    : 0;
  const total = Math.max(0, subtotal - discount) + fee;

  async function applyPromo() {
    const code = promoInput.trim();
    if (!code) return;
    setPromoLoading(true);
    const { promo: result, error } = await lookupPromo(code, event.slug);
    setPromoLoading(false);
    if (!result) {
      toast.error(error);
      return;
    }
    setPromo(result);
    const value = discountFor(
      { discount_type: result.discountType, discount_value: result.discountValue },
      subtotal,
      quantity,
    );
    toast.success(
      value > 0
        ? `Code ${result.code} appliqué : -${formatPrice(value)}.`
        : `Code ${result.code} appliqué.`,
    );
  }

  const checkPaymentStatus = useCallback(
    async (current: Pending): Promise<"paid" | "failed" | "pending"> => {
      if (inFlightRef.current) return "pending";
      inFlightRef.current = true;
      try {
        const res = await fetch(
          `/api/payments/status?ref=${current.paymentId}`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (data.status === "paid") {
          router.push(current.confirmUrl);
          return "paid";
        }
        if (data.status === "failed") {
          toast.error("Paiement échoué ou annulé. Réessayez.");
          setPending(null);
          setLoading(false);
          return "failed";
        }
        return "pending";
      } catch {
        return "pending";
      } finally {
        inFlightRef.current = false;
      }
    },
    [router]
  );

  useEffect(() => {
    if (!pending) return;
    let cancelled = false;
    let attempts = 0;

    const schedule = () => {
      if (cancelled || attempts >= 90) return;
      pollRef.current = setTimeout(async () => {
        attempts += 1;
        const status = await checkPaymentStatus(pending);
        if (!cancelled && status === "pending") schedule();
      }, 1500);
    };

    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void checkPaymentStatus(pending);
      }
    };

    schedule();
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      cancelled = true;
      if (pollRef.current) clearTimeout(pollRef.current);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [pending, checkPaymentStatus]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setLoading(true);
    try {
      const res = await fetch("/api/payments/initiate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventSlug: event.slug,
          quantity,
          ticketType: event.ticket_type,
          holderName: String(form.get("holderName")),
          phone: String(form.get("phone")),
          provider,
          tierId: tierId || undefined,
          promoCode: promo?.code,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Une erreur est survenue.");
        setLoading(false);
        return;
      }
      if (data.mode === "integrated") {
        setPending({
          provider: data.provider,
          paymentId: data.paymentId,
          cashoutUrl: data.cashoutUrl ?? null,
          confirmUrl: data.confirmUrl,
        });
        if (data.cashoutUrl) window.open(data.cashoutUrl, "_blank");
        return;
      }
      window.location.href = data.redirect;
    } catch {
      toast.error("Connexion impossible. Réessayez.");
      setLoading(false);
    }
  }

  if (pending) {
    const isWave = pending.provider === "wave";
    return (
      <div className="space-y-5 text-center">
        <ProviderLogo
          provider={isWave ? "wave" : "orange_money"}
          size={64}
          className="mx-auto shadow-md"
        />
        <h3 className="text-xl font-bold text-slate-900">
          Validez le paiement sur votre téléphone
        </h3>
        {isWave ? (
          <p className="text-slate-500">
            Ouvrez Wave pour confirmer le paiement de{" "}
            <strong>{formatPrice(total)}</strong>. Si l&apos;onglet Wave ne
            s&apos;est pas ouvert, utilisez le bouton ci-dessous.
          </p>
        ) : (
          <p className="text-slate-500">
            Une demande de paiement de <strong>{formatPrice(total)}</strong> a
            été envoyée à votre numéro Orange Money. Confirmez-la sur votre
            téléphone (notification ou code USSD).
          </p>
        )}

        {isWave && pending.cashoutUrl && (
          <LinkButton
            href={pending.cashoutUrl}
            target="_blank"
            size="lg"
            className="w-full"
          >
            Ouvrir Wave pour payer
          </LinkButton>
        )}

        <div className="flex items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          En attente de confirmation…
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={checkingNow}
          onClick={async () => {
            setCheckingNow(true);
            const status = await checkPaymentStatus(pending);
            setCheckingNow(false);
            if (status === "pending") {
              toast.info("Paiement pas encore confirmé par l'opérateur. Nouvelle vérification en cours…");
            }
          }}
        >
          {checkingNow ? "Vérification…" : "J'ai déjà payé — vérifier maintenant"}
        </Button>
        <p className="text-xs text-slate-400">
          Cette page se met à jour automatiquement dès le paiement validé.
        </p>
        <button
          type="button"
          onClick={() => {
            if (pollRef.current) clearTimeout(pollRef.current);
            setPending(null);
            setLoading(false);
          }}
          className="text-sm text-slate-400 underline hover:text-slate-600"
        >
          Annuler
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      {tiers.length > 0 && (
        <div>
          <Label>Catégorie de ticket</Label>
          <div className="space-y-2">
            {tiers.map((t) => {
              const tt = getTierTheme(t.name);
              const active = tierId === t.id;
              const tierDesign = pickDesign(designs, t.name);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTierId(t.id)}
                  className={`flex w-full items-center justify-between gap-3 rounded-xl border-2 px-4 py-3 text-left transition-colors ${
                    active ? tt.ring : "border-slate-200 hover:border-slate-300"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5 font-medium text-slate-800">
                    {tierDesign ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={tierDesign.imageUrl}
                        alt=""
                        className="h-8 w-auto shrink-0 rounded border border-slate-200 object-cover"
                        style={{ aspectRatio: `${tierDesign.widthMm} / ${tierDesign.heightMm}` }}
                      />
                    ) : (
                      <span className={`h-3 w-3 shrink-0 rounded-full ${tt.dot}`} />
                    )}
                    <span className="truncate">{t.name}</span>
                  </span>
                  <span className={`shrink-0 font-semibold ${active ? tt.text : "text-slate-700"}`}>
                    {t.price > 0 ? formatPrice(t.price) : "Gratuit"}
                  </span>
                </button>
              );
            })}
          </div>
          {selectedDesign && selectedTier && (
            <div className="mt-3 overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 p-3">
              <p className="mb-2 text-xs font-semibold text-slate-600">
                Aperçu de votre billet — {selectedTier.name}
              </p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={selectedDesign.imageUrl}
                alt={`Aperçu du billet ${selectedTier.name}`}
                className="w-full rounded-lg border border-slate-200 bg-white object-cover shadow-sm"
                style={{ aspectRatio: `${selectedDesign.widthMm} / ${selectedDesign.heightMm}` }}
              />
              <p className="mt-2 text-[11px] text-slate-500">
                Votre QR code unique s&apos;affichera automatiquement sur ce billet dès la confirmation du paiement.
              </p>
            </div>
          )}
        </div>
      )}

      <div>
        <Label>Quantité</Label>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setQuantity((q) => Math.max(1, q - 1))}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 hover:bg-slate-50"
          >
            <Minus className="h-4 w-4" />
          </button>
          <span className="w-10 text-center text-lg font-semibold">{quantity}</span>
          <button
            type="button"
            onClick={() => setQuantity((q) => Math.min(10, q + 1))}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 hover:bg-slate-50"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div>
        <Label htmlFor="holderName">Nom du participant</Label>
        <Input id="holderName" name="holderName" required placeholder="Nom complet" />
      </div>

      <div>
        <Label htmlFor="phone">
          Numéro de téléphone {isFree ? "(facultatif)" : "(mobile money)"}
        </Label>
        <Input
          id="phone"
          name="phone"
          type="tel"
          required={!isFree}
          placeholder="77 000 00 00"
        />
      </div>

      {!isFree && (
        <div>
          <Label>Moyen de paiement</Label>
          <div className="grid grid-cols-2 gap-3">
            {PAYMENT_PROVIDERS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setProvider(p.id)}
                className={`flex items-center justify-center gap-2.5 rounded-xl border-2 px-3 py-2.5 text-sm font-semibold transition-colors ${
                  provider === p.id
                    ? "border-brand-600 bg-brand-50 text-brand-700"
                    : "border-slate-200 text-slate-600 hover:border-slate-300"
                }`}
              >
                <ProviderLogo provider={p.id} size={32} />
                <span className="text-left leading-tight">{p.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div>
        <Label htmlFor="promo">Code promo (optionnel)</Label>
        {promo ? (
          <div className="flex items-center justify-between rounded-xl border-2 border-brand-200 bg-brand-50 px-4 py-2.5 text-sm">
            <span className="flex items-center gap-2 font-medium text-brand-700">
              <Tag className="h-4 w-4" />
              {promo.code}
              <span className="font-normal text-brand-600/80">
                · {promo.ownerName}
              </span>
            </span>
            <button
              type="button"
              onClick={() => {
                setPromo(null);
                setPromoInput("");
              }}
              className="text-brand-600 hover:text-brand-800"
              aria-label="Retirer le code promo"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="flex gap-2">
            <Input
              id="promo"
              value={promoInput}
              onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
              placeholder="Ex. AMBA10"
              autoComplete="off"
            />
            <Button
              type="button"
              variant="outline"
              onClick={applyPromo}
              disabled={promoLoading || !promoInput.trim()}
            >
              {promoLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                "Appliquer"
              )}
            </Button>
          </div>
        )}
      </div>

      {/* Total + CTA — épinglé en bas de l'écran sur mobile pour rester accessible. */}
      <div className="sticky bottom-0 z-10 -mx-5 space-y-3 border-t border-slate-100 bg-white/95 px-5 pb-4 pt-3 backdrop-blur sm:-mx-8 sm:px-8 lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:px-0 lg:pt-0 lg:backdrop-blur-none">
        <div className="flex items-center gap-3 lg:block lg:space-y-3">
          <div className="min-w-0 flex-1 lg:flex lg:items-center lg:justify-between lg:rounded-2xl lg:bg-gradient-to-br lg:from-brand-50 lg:to-brand-100/60 lg:px-5 lg:py-3.5">
            <div>
              <span className="block text-xs font-medium text-brand-700 lg:text-sm">
                {isFree ? "Total" : "À payer"}
                {quantity > 1 && (
                  <span className="font-normal text-brand-600/80">
                    {" "}
                    · {quantity} tickets
                  </span>
                )}
              </span>
              {discount > 0 && (
                <span className="block text-xs font-medium text-emerald-600">
                  Réduction {promo?.code} : -{formatPrice(discount)}
                </span>
              )}
            </div>
            <span className="block truncate text-xl font-extrabold text-brand-700 lg:text-2xl">
              {formatPrice(total)}
            </span>
          </div>

          <Button
            type="submit"
            size="lg"
            className="shrink-0 lg:w-full"
            disabled={loading}
          >
            {loading ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                Traitement...
              </>
            ) : isFree ? (
              "Obtenir mon ticket"
            ) : (
              <>
                <span className="lg:hidden">Payer</span>
                <span className="hidden lg:inline">
                  Payer {formatPrice(total)}
                </span>
              </>
            )}
          </Button>
        </div>
        <p className="hidden items-center justify-center gap-1.5 text-center text-xs text-slate-400 lg:flex">
          <ShieldCheck className="h-3.5 w-3.5" />
          Paiement sécurisé via Wave &amp; Orange Money.
        </p>
      </div>
    </form>
  );
}
