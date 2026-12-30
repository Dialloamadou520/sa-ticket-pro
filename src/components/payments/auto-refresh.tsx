"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

/**
 * Interroge `/api/payments/status` pour détecter immédiatement la confirmation
 * DexPay (notamment au retour depuis l'application Wave/Orange Money), puis
 * rafraîchit la page une seule fois pour afficher le billet.
 */
export function AutoRefresh({
  paymentRef,
  intervalMs = 1500,
  maxAttempts = 60,
}: {
  paymentRef: string;
  intervalMs?: number;
  maxAttempts?: number;
}) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);
  const inFlight = useRef(false);

  const check = useCallback(async () => {
    if (inFlight.current) return false;
    inFlight.current = true;
    try {
      const res = await fetch(
        `/api/payments/status?ref=${encodeURIComponent(paymentRef)}`,
        { cache: "no-store" }
      );
      const data = (await res.json()) as { status?: string };
      if (data.status === "paid") {
        router.refresh();
      }
      // On laisse la boucle continuer tant que ce composant reste monté
      // (il se démonte dès que les tickets apparaissent après refresh), afin
      // de ne jamais bloquer si le paiement est « paid » juste avant l'insert des tickets.
      return false;
    } catch {
      return false;
    } finally {
      inFlight.current = false;
    }
  }, [paymentRef, router]);

  useEffect(() => {
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      if (cancelled || attempts >= maxAttempts) return;
      attempts += 1;
      const done = await check();
      if (!cancelled && !done) {
        timer = setTimeout(tick, intervalMs);
      }
    };

    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void check();
      }
    };

    timer = setTimeout(tick, intervalMs);
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [check, intervalMs, maxAttempts]);

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={checking}
      onClick={async () => {
        setChecking(true);
        await check();
        setChecking(false);
      }}
      className="mt-4"
    >
      {checking ? "Vérification…" : "Vérifier maintenant"}
    </Button>
  );
}
