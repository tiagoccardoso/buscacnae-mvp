import { AsyncLocalStorage } from "node:async_hooks";

/** Contexto de atribuição do consumo (quem/qual funcionalidade). Fica só no servidor. */
export type UsageContext = { profileId?: string | null; feature?: string | null; searchId?: string | null; orderId?: string | null; reason?: string | null };

const storage = new AsyncLocalStorage<UsageContext>();

export function runWithUsageContext<T>(context: UsageContext, fn: () => Promise<T>): Promise<T> {
  const parent = storage.getStore();
  return storage.run({ ...parent, ...context }, fn);
}

export function getUsageContext(): UsageContext {
  return storage.getStore() ?? {};
}
