import { hasQueryExecutorForTests } from "@/lib/db";

/**
 * Operações auxiliares de banco (registro de consumo, trava de deduplicação, configurações) ficam desligadas em
 * processos do runner de testes sem executor de banco de teste: evitam rede/banco real e não alteram a contagem
 * de requisições dos testes dos provedores. Também há uma chave de desligamento operacional.
 */
export function isAuxiliaryDbEnabled() {
  if (process.env.NODE_TEST_CONTEXT && !hasQueryExecutorForTests()) return false;
  return process.env.USAGE_TRACKING_DISABLED !== "true";
}
