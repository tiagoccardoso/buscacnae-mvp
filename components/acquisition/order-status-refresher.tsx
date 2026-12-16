"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Atualiza a tela do pedido enquanto ele estiver sendo processado (pausa se a aba estiver oculta). */
export function OrderStatusRefresher({ active, everyMs = 4000, maxMs = 10 * 60_000 }: { active: boolean; everyMs?: number; maxMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const startedAt = Date.now();
    const id = window.setInterval(() => {
      // Para depois de um tempo (a página continua correta ao recarregar; o cron conclui pedidos parados).
      if (Date.now() - startedAt > maxMs) { window.clearInterval(id); return; }
      if (document.visibilityState === "visible") router.refresh();
    }, everyMs);
    return () => window.clearInterval(id);
  }, [active, everyMs, maxMs, router]);
  return null;
}
