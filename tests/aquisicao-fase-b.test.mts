import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

delete process.env.DATABASE_URL;
const { setQueryExecutorForTests } = await import("../lib/db.ts");
const core = await import("../lib/acquisition/core.ts");

const ROOT = join(import.meta.dirname, "..");
const USER = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
let db: PGlite;

before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`CREATE TABLE users (id UUID PRIMARY KEY, email TEXT, is_active BOOLEAN DEFAULT TRUE);
    INSERT INTO users (id, email) VALUES ('${USER}', 'a@x.test'), ('${OTHER}', 'b@x.test');`);
  await db.exec(readFileSync(join(ROOT, "sql/neon_api_consumption.sql"), "utf8").replace(/ALTER TABLE provider_usage_events[^;]*;/g, ""));
  await db.exec(readFileSync(join(ROOT, "sql/neon_acquisition_orders.sql"), "utf8"));
  await db.exec(readFileSync(join(ROOT, "sql/neon_acquisition_orders.sql"), "utf8")); // idempotente
  setQueryExecutorForTests({
    async query(text, params) { return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows; },
    async transaction() { return []; }
  });
});
after(() => setQueryExecutorForTests(null));

/** Provedor simulado: `available` registros por categoria, páginas de `limit`; conta registros devolvidos (= créditos). */
function fakeProvider(available: Record<string, number>) {
  const state = { calls: 0, rowsReturned: 0, pages: [] as Array<{ category: string; page: number; limit: number }> };
  return {
    state,
    async fetchPage(_f: Record<string, unknown>, category: string, page: number, limit: number) {
      state.calls += 1;
      state.pages.push({ category, page, limit });
      const total = available[category] ?? 0;
      const start = (page - 1) * limit;
      const n = Math.max(0, Math.min(limit, total - start));
      state.rowsReturned += n;
      return { total, rows: n, cnpjs: Array.from({ length: n }, (_, i) => String(10_000_000_000_000 + start + i)) };
    }
  };
}

const FILTERS = { cnae: "4781400", stateCode: "PR", cityName: "curitiba" };

describe("cotação", () => {
  test("hash é determinístico e ignora ordem das chaves e vazios", () => {
    assert.equal(core.hashFilters({ a: 1, b: "x", c: "" }), core.hashFilters({ b: "x", a: 1, c: null }));
    assert.notEqual(core.hashFilters({ a: 1 }), core.hashFilters({ a: 2 }));
  });
  test("conta por categoria com 4 chamadas de 1 registro, mantém cumulatividade e reaproveita o cache", async () => {
    const p = fakeProvider({ basic: 1000, phone: 600, email: 300, complete: 5000 });
    const q = await core.createQuote({ profileId: USER, filters: FILTERS, provider: p, ttlHours: 24 });
    assert.deepEqual(q.counts, { basic: 1000, phone: 600, email: 300, complete: 300 }, "completo = interseção: nunca excede telefone nem e-mail");
    assert.equal(p.state.calls, 4);
    assert.equal(p.state.rowsReturned, 4, "4 créditos para cotar 4 categorias");
    assert.ok(p.state.pages.every((x) => x.limit === 1 && x.page === 1));
    assert.equal(q.countsConfirmed, false, "custo real da contagem ainda não validado");
    const again = await core.createQuote({ profileId: OTHER, filters: { ...FILTERS }, provider: p, ttlHours: 24 });
    assert.equal(p.state.calls, 4, "segunda cotação não chama o fornecedor");
    assert.equal(again.fromCache, true);
    assert.notEqual(again.id, q.id);
  });
});

describe("controle de custo da cotação", () => {
  test("limite de cotações novas por cliente por hora", async () => {
    const p = fakeProvider({ basic: 10, phone: 5, email: 5, complete: 2 });
    const other = "33333333-3333-3333-3333-333333333333";
    await db.exec(`INSERT INTO users (id, email) VALUES ('${other}', 'c@x.test')`);
    await core.createQuote({ profileId: other, filters: { cnae: "9999991" }, provider: p, ttlHours: 24, maxQuotesPerHour: 2 });
    await core.createQuote({ profileId: other, filters: { cnae: "9999992" }, provider: p, ttlHours: 24, maxQuotesPerHour: 2 });
    await assert.rejects(core.createQuote({ profileId: other, filters: { cnae: "9999993" }, provider: p, ttlHours: 24, maxQuotesPerHour: 2 }), (e: any) => e.code === "rate_limited");
  });
});

describe("pedido", () => {
  test("quantidade limitada ao contado, valor mínimo e cotação de outro cliente", async () => {
    const p = fakeProvider({ basic: 100, phone: 50, email: 20, complete: 10 });
    const q = await core.createQuote({ profileId: USER, filters: { ...FILTERS, cnae: "1111111" }, provider: p, ttlHours: 24 });
    await assert.rejects(core.createOrderFromQuote({ profileId: USER, quoteId: q.id, category: "complete", quantity: 11 }), (e: any) => e.code === "invalid_quantity");
    await assert.rejects(core.createOrderFromQuote({ profileId: USER, quoteId: q.id, category: "basic", quantity: 5 }), (e: any) => e.code === "below_minimum");
    await assert.rejects(core.createOrderFromQuote({ profileId: OTHER, quoteId: q.id, category: "basic", quantity: 50 }), (e: any) => e.code === "quote_not_found");
    const order = await core.createOrderFromQuote({ profileId: USER, quoteId: q.id, category: "phone", quantity: 40 });
    assert.equal(order.status, "pending_payment");
    assert.equal(order.amount_cents, 400);
    assert.equal(order.unit_amount_cents, 10);
  });
});

async function newPaidOrder(quantity: number, available: number, category: "basic" | "phone" = "basic") {
  const p = fakeProvider({ basic: available, phone: available, email: available, complete: available });
  const buyer = randomUUID(); // um cliente por pedido: o limite de pendentes é por cliente
  await db.query(`INSERT INTO users (id, email) VALUES ($1, $2)`, [buyer, `${buyer}@x.test`]);
  const q = await core.createQuote({ profileId: buyer, filters: { ...FILTERS, cnae: String(Math.random()).slice(2, 9) }, provider: p, ttlHours: 24 });
  const order = await core.createOrderFromQuote({ profileId: buyer, quoteId: q.id, category, quantity });
  const evt = { eventId: `evt_${order.id}`, eventType: "checkout.session.completed", orderId: order.id, checkoutSessionId: `cs_${order.id}`,
    paymentIntentId: `pi_${order.id}`, amountTotalCents: order.amount_cents, currency: "BRL", paymentStatus: "paid" };
  return { order, evt };
}

describe("pagamento idempotente", () => {
  test("mesmo evento duas vezes e eventos distintos do mesmo pedido pagam uma única vez", async () => {
    const { order, evt } = await newPaidOrder(20, 100);
    assert.equal(await core.confirmOrderPaid(evt), "paid");
    assert.equal(await core.confirmOrderPaid(evt), "duplicate");
    assert.equal(await core.confirmOrderPaid({ ...evt, eventId: "evt_outro" }), "duplicate");
    const row = (await db.query<{ status: string }>(`SELECT status FROM acquisition_orders WHERE id = $1`, [order.id])).rows[0];
    assert.equal(row.status, "paid");
  });
  test("valor ou moeda divergentes não liberam aquisição; pagamento não confirmado é ignorado", async () => {
    const a = await newPaidOrder(20, 100);
    assert.equal(await core.confirmOrderPaid({ ...a.evt, amountTotalCents: a.evt.amountTotalCents - 1 }), "mismatch");
    const b = await newPaidOrder(20, 100);
    assert.equal(await core.confirmOrderPaid({ ...b.evt, currency: "usd" }), "mismatch");
    const c = await newPaidOrder(20, 100);
    assert.equal(await core.confirmOrderPaid({ ...c.evt, paymentStatus: "unpaid" }), "ignored");
    assert.equal(await core.confirmOrderPaid({ ...a.evt, amountTotalCents: a.evt.amountTotalCents - 1 }), "duplicate", "mesmo evento divergente não reprocessa");
    assert.equal(await core.confirmOrderPaid({ ...a.evt, eventId: "evt_inexistente", orderId: "00000000-0000-0000-0000-000000000000" }), "mismatch", "pedido inexistente");
    const st = (await db.query<{ status: string }>(`SELECT status FROM acquisition_orders WHERE id = ANY($1)`, [[a.order.id, b.order.id, c.order.id]])).rows;
    assert.ok(st.every((r) => r.status === "pending_payment"));
  });
});

describe("aquisição", () => {
  test("compra exatamente a quantidade vendida, sem créditos extras", async () => {
    const { order, evt } = await newPaidOrder(60, 500);
    await core.confirmOrderPaid(evt);
    const prov = fakeProvider({ basic: 500 });
    const r = await core.runAcquisitionStep({ orderId: order.id, provider: prov, maxPagesPerStep: 10 });
    assert.equal(r.status, "completed");
    assert.equal(r.delivered, 60);
    assert.equal(prov.state.rowsReturned, 60, "nenhum registro a mais que o vendido");
    const used = (await db.query<{ credits_used: number }>(`SELECT credits_used FROM credit_reservations WHERE order_id = $1`, [order.id])).rows[0];
    assert.equal(Number(used.credits_used), 60);
  });
  test("retoma de onde parou, sem recomprar nem duplicar", async () => {
    const { order, evt } = await newPaidOrder(100, 500);
    await core.confirmOrderPaid(evt);
    const prov = fakeProvider({ basic: 500 });
    const first = await core.runAcquisitionStep({ orderId: order.id, provider: prov, maxPagesPerStep: 1 });
    assert.equal(first.status, "processing");
    assert.equal(first.delivered, 50);
    const second = await core.runAcquisitionStep({ orderId: order.id, provider: prov, maxPagesPerStep: 5 });
    assert.equal(second.status, "completed");
    assert.equal(prov.state.rowsReturned, 100);
    const items = (await db.query(`SELECT 1 FROM acquisition_order_items WHERE order_id = $1`, [order.id])).rows.length;
    assert.equal(items, 100);
    const again = await core.runAcquisitionStep({ orderId: order.id, provider: prov });
    assert.equal(again.status, "skipped");
    assert.equal(prov.state.rowsReturned, 100, "pedido concluído não compra de novo");
  });
  test("falha do fornecedor no meio preserva o progresso e a retomada continua", async () => {
    const { order, evt } = await newPaidOrder(100, 500);
    await core.confirmOrderPaid(evt);
    const good = fakeProvider({ basic: 500 });
    let calls = 0;
    const flaky = { async fetchPage(...a: Parameters<typeof good.fetchPage>) { calls += 1; if (calls === 2) throw new Error("fornecedor caiu"); return good.fetchPage(...a); } };
    await assert.rejects(core.runAcquisitionStep({ orderId: order.id, provider: flaky, maxPagesPerStep: 5 }), /fornecedor caiu/);
    const mid = (await db.query<{ delivered_count: number; status: string }>(`SELECT delivered_count, status FROM acquisition_orders WHERE id = $1`, [order.id])).rows[0];
    assert.equal(mid.delivered_count, 50);
    assert.equal(mid.status, "processing");
    const done = await core.runAcquisitionStep({ orderId: order.id, provider: good });
    assert.equal(done.status, "completed");
    assert.equal(good.state.rowsReturned, 100);
  });
  test("duas execuções simultâneas: só uma trabalha (trava por pedido)", async () => {
    const { order, evt } = await newPaidOrder(50, 500);
    await core.confirmOrderPaid(evt);
    const prov = fakeProvider({ basic: 500 });
    const slow = { async fetchPage(...a: Parameters<typeof prov.fetchPage>) { await new Promise((r) => setTimeout(r, 40)); return prov.fetchPage(...a); } };
    const [a, b] = await Promise.all([core.runAcquisitionStep({ orderId: order.id, provider: slow }), core.runAcquisitionStep({ orderId: order.id, provider: slow })]);
    assert.deepEqual([a.status, b.status].sort(), ["busy", "completed"]);
    assert.equal(prov.state.rowsReturned, 50);
  });
  test("base menor que o pago: entrega parcial", async () => {
    const { order, evt } = await newPaidOrder(100, 500);
    await core.confirmOrderPaid(evt);
    const prov = fakeProvider({ basic: 70 });
    const r = await core.runAcquisitionStep({ orderId: order.id, provider: prov, maxPagesPerStep: 10 });
    assert.equal(r.status, "partially_fulfilled");
    assert.equal(r.delivered, 70);
  });
});

describe("orçamento de créditos", () => {
  test("contador por ciclo: nunca passa do teto e a retomada não reserva de novo", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push((await newPaidOrder(20, 100)).order.id);
    const credits = core.creditsForOrder(20);
    const limit = 3 * credits + 5; // cabem exatamente 3
    const results = await Promise.all(ids.map((id) => core.reserveCredits(id, credits, limit, "2099-01")));
    assert.equal(results.filter(Boolean).length, 3);
    assert.equal(await core.reserveCredits(ids[0], credits, limit, "2099-01"), true, "retomada de pedido já reservado");
    const state = (await db.query<{ reserved: number }>(`SELECT reserved FROM credit_budget_state WHERE cycle_key = '2099-01'`)).rows[0];
    assert.equal(Number(state.reserved), 3 * credits);
  });
  test("pedido maior que o teto inteiro nunca reserva", async () => {
    const { order } = await newPaidOrder(20, 100);
    assert.equal(await core.reserveCredits(order.id, 500, 100, "2099-02"), false);
    assert.equal((await db.query(`SELECT 1 FROM credit_budget_state WHERE cycle_key = '2099-02'`)).rows.length, 0);
  });
  test("concluir devolve ao ciclo o que não foi gasto", async () => {
    const { order, evt } = await newPaidOrder(20, 100);
    await core.confirmOrderPaid(evt);
    const before = Number((await db.query<{ reserved: number }>(`SELECT COALESCE(SUM(reserved),0) AS reserved FROM credit_budget_state WHERE cycle_key = $1`, [core.currentCycleKey()])).rows[0]?.reserved ?? 0);
    const r = await core.runAcquisitionStep({ orderId: order.id, provider: fakeProvider({ basic: 100 }), creditLimit: 100000 });
    assert.equal(r.status, "completed");
    const after = Number((await db.query<{ reserved: number }>(`SELECT COALESCE(SUM(reserved),0) AS reserved FROM credit_budget_state WHERE cycle_key = $1`, [core.currentCycleKey()])).rows[0].reserved);
    assert.equal(after - before, 20, "fica reservado só o que foi gasto (20 registros)");
  });
  test("sem crédito suficiente: nada é comprado, pedido falha e o pago é reembolsado por inteiro", async () => {
    const { order, evt } = await newPaidOrder(20, 100);
    await core.confirmOrderPaid(evt);
    const prov = fakeProvider({ basic: 100 });
    const r = await core.runAcquisitionStep({ orderId: order.id, provider: prov, creditLimit: 10 });
    assert.equal(r.status, "failed");
    assert.equal(prov.state.calls, 0);
    const calls: Array<{ amountCents: number; idempotencyKey: string }> = [];
    const out = await core.settlePartialOrder(order.id, async (a) => { calls.push(a); });
    assert.equal(out.refundedCents, order.amount_cents);
    assert.equal(calls[0].amountCents, order.amount_cents);
    const row = (await db.query<{ status: string; refunded_cents: number }>(`SELECT status, refunded_cents FROM acquisition_orders WHERE id = $1`, [order.id])).rows[0];
    assert.equal(row.status, "refunded");
    assert.equal(Number(row.refunded_cents), order.amount_cents);
  });
});

describe("robustez da aquisição", () => {
  test("quantidade prima acima da página: páginas variáveis, sem comprar a mais", async () => {
    assert.equal(core.pickPageSize(0, 97, 50), 50);
    assert.equal(core.pickPageSize(50, 47, 50), 25, "50 % 25 == 0");
    const { order, evt } = await newPaidOrder(97, 500);
    await core.confirmOrderPaid(evt);
    const prov = fakeProvider({ basic: 500 });
    const r = await core.runAcquisitionStep({ orderId: order.id, provider: prov, maxPagesPerStep: 20 });
    assert.equal(r.status, "completed");
    assert.equal(r.delivered, 97);
    assert.equal(prov.state.rowsReturned, 97, "exatamente o vendido");
    assert.ok(prov.state.pages.length < 20, `poucas páginas (${prov.state.pages.length})`);
    // mesmo registro nunca foi pedido em duas páginas: deslocamentos consecutivos
    let expected = 0;
    for (const pg of prov.state.pages) { assert.equal((pg.page - 1) * pg.limit, expected); expected += pg.limit; }
  });
  test("pedido acima de 250 registros avança em várias execuções (retomada)", async () => {
    const { order, evt } = await newPaidOrder(400, 2000);
    await core.confirmOrderPaid(evt);
    const prov = fakeProvider({ basic: 2000 });
    let last = await core.runAcquisitionStep({ orderId: order.id, provider: prov, maxPagesPerStep: 5 });
    assert.equal(last.status, "processing");
    assert.ok((await core.listStalledOrderIds(0, 50)).includes(order.id), "aparece para a retomada por cron");
    for (let i = 0; i < 5 && last.status === "processing"; i += 1) last = await core.runAcquisitionStep({ orderId: order.id, provider: prov, maxPagesPerStep: 5 });
    assert.equal(last.status, "completed");
    assert.equal(prov.state.rowsReturned, 400);
  });
  test("sem trava disponível (modo degradado) o pedido NÃO é processado", async () => {
    const { order, evt } = await newPaidOrder(20, 100);
    await core.confirmOrderPaid(evt);
    process.env.USAGE_TRACKING_DISABLED = "true";
    try {
      const prov = fakeProvider({ basic: 100 });
      const r = await core.runAcquisitionStep({ orderId: order.id, provider: prov });
      assert.equal(r.status, "busy");
      assert.equal(prov.state.calls, 0);
    } finally {
      delete process.env.USAGE_TRACKING_DISABLED;
    }
  });
  test("cursor desatualizado não grava nem recompra (execução atrasada)", async () => {
    const { order, evt } = await newPaidOrder(100, 500);
    await core.confirmOrderPaid(evt);
    const prov = fakeProvider({ basic: 500 });
    // Outra execução avançou o cursor depois de esta ler o pedido: simulamos com um provedor que move o cursor no meio.
    const racing = { async fetchPage(...a: Parameters<typeof prov.fetchPage>) { await db.query(`UPDATE acquisition_orders SET next_offset = next_offset + 7 WHERE id = $1`, [order.id]); return prov.fetchPage(...a); } };
    const r = await core.runAcquisitionStep({ orderId: order.id, provider: racing });
    assert.equal(r.status, "busy");
    const items = (await db.query(`SELECT 1 FROM acquisition_order_items WHERE order_id = $1`, [order.id])).rows.length;
    assert.equal(items, 0, "nenhum registro gravado pela execução atrasada");
  });
  test("checkout expirado marca o pedido pendente como falho sem afetar pedidos pagos", async () => {
    const a = await newPaidOrder(20, 100);
    const b = await newPaidOrder(20, 100);
    await core.confirmOrderPaid(b.evt);
    await core.markOrderUnpaid(a.order.id);
    await core.markOrderUnpaid(b.order.id);
    const rows = (await db.query<{ id: string; status: string }>(`SELECT id, status FROM acquisition_orders WHERE id = ANY($1)`, [[a.order.id, b.order.id]])).rows;
    assert.equal(rows.find((r) => r.id === a.order.id)?.status, "failed");
    assert.equal(rows.find((r) => r.id === b.order.id)?.status, "paid");
  });
});

describe("reembolso proporcional", () => {
  test("cálculo: piso do proporcional, limitado ao pago menos reembolsos", () => {
    assert.equal(core.computeRefundCents({ amountPaidCents: 1000, contracted: 100, delivered: 70, alreadyRefundedCents: 0 }), 300);
    assert.equal(core.computeRefundCents({ amountPaidCents: 1001, contracted: 3, delivered: 1, alreadyRefundedCents: 0 }), 667);
    assert.equal(core.computeRefundCents({ amountPaidCents: 1000, contracted: 100, delivered: 100, alreadyRefundedCents: 0 }), 0);
    assert.equal(core.computeRefundCents({ amountPaidCents: 1000, contracted: 100, delivered: 0, alreadyRefundedCents: 900 }), 100);
  });
  test("reembolsa uma vez, com chave de idempotência por pedido (mock, sem Stripe real)", async () => {
    const { order, evt } = await newPaidOrder(100, 500);
    await core.confirmOrderPaid(evt);
    await core.runAcquisitionStep({ orderId: order.id, provider: fakeProvider({ basic: 70 }), maxPagesPerStep: 10 });
    const calls: Array<{ paymentIntentId: string; amountCents: number; idempotencyKey: string }> = [];
    const refund = async (a: (typeof calls)[number]) => { calls.push(a); };
    const first = await core.settlePartialOrder(order.id, refund);
    assert.equal(first.refundedCents, 150); // 30 não entregues × R$0,05
    const second = await core.settlePartialOrder(order.id, refund);
    assert.equal(second.refundedCents, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].idempotencyKey, `acq-refund:${order.id}:150`);
  });
  test("falha do Stripe: a intenção fica registrada e a nova tentativa reusa valor e chave (sem reembolso em dobro)", async () => {
    const { order, evt } = await newPaidOrder(100, 500);
    await core.confirmOrderPaid(evt);
    await core.runAcquisitionStep({ orderId: order.id, provider: fakeProvider({ basic: 70 }), maxPagesPerStep: 10 });
    await assert.rejects(core.settlePartialOrder(order.id, async () => { throw new Error("stripe fora"); }), /stripe fora/);
    const mid = (await db.query<{ refund_pending_cents: number; refunded_cents: number }>(`SELECT refund_pending_cents, refunded_cents FROM acquisition_orders WHERE id = $1`, [order.id])).rows[0];
    assert.equal(Number(mid.refund_pending_cents), 150);
    assert.equal(Number(mid.refunded_cents), 0);
    const keys: string[] = [];
    const ok = await core.settlePartialOrder(order.id, async (a) => { keys.push(`${a.idempotencyKey}|${a.amountCents}`); });
    assert.equal(ok.refundedCents, 150);
    assert.deepEqual(keys, [`acq-refund:${order.id}:150|150`]);
    const end = (await db.query<{ refund_pending_cents: number; refunded_cents: number }>(`SELECT refund_pending_cents, refunded_cents FROM acquisition_orders WHERE id = $1`, [order.id])).rows[0];
    assert.equal(Number(end.refunded_cents), 150);
    assert.equal(Number(end.refund_pending_cents), 0);
  });
});

describe("eventos do Stripe", () => {
  test("reconhece checkout expirado/falho de aquisição", () => {
    const e = { id: "evt_x", type: "checkout.session.expired", data: { object: { id: "cs_x", metadata: { acquisition_order_id: "o9" } } } };
    assert.equal(core.parseAcquisitionUnpaidEvent(e as never), "o9");
    assert.equal(core.parseAcquisitionUnpaidEvent({ ...e, data: { object: { id: "cs_x", metadata: { order_id: "z" } } } } as never), null);
  });
  test("reconhece pedido de aquisição; ignora eventos do fluxo antigo e de outros tipos", () => {
    const base = { id: "evt_1", type: "checkout.session.completed", data: { object: { id: "cs_1", metadata: { acquisition_order_id: "o1" }, payment_status: "paid", amount_total: 500, currency: "brl", payment_intent: "pi_1" } } };
    assert.deepEqual(core.parseAcquisitionPaidEvent(base as never), { eventId: "evt_1", eventType: "checkout.session.completed", orderId: "o1", checkoutSessionId: "cs_1", paymentIntentId: "pi_1", amountTotalCents: 500, currency: "brl", paymentStatus: "paid" });
    assert.equal(core.parseAcquisitionPaidEvent({ ...base, data: { object: { ...base.data.object, metadata: { order_id: "x" } } } } as never), null);
    assert.equal(core.parseAcquisitionPaidEvent({ ...base, type: "payment_intent.created" } as never), null);
    assert.equal(core.parseAcquisitionPaidEvent({ ...base, type: "checkout.session.async_payment_succeeded" } as never)?.orderId, "o1");
  });
});

describe("reembolsos pendentes e reserva", () => {
  test("pedido terminal sem reembolso aparece para o cron e some depois de reembolsado", async () => {
    const { order, evt } = await newPaidOrder(100, 500);
    await core.confirmOrderPaid(evt);
    await core.runAcquisitionStep({ orderId: order.id, provider: fakeProvider({ basic: 70 }), maxPagesPerStep: 10 });
    assert.ok((await core.listUnsettledOrderIds(0, 100)).includes(order.id));
    await core.settlePartialOrder(order.id, async () => undefined);
    assert.ok(!(await core.listUnsettledOrderIds(0, 100)).includes(order.id));
  });
  test("reserva: contador e reserva gravados juntos (soma do ciclo = soma das reservas)", async () => {
    const a = (await newPaidOrder(20, 100)).order.id;
    const b = (await newPaidOrder(20, 100)).order.id;
    await core.reserveCredits(a, 100, null, "2099-03");
    await core.reserveCredits(b, 50, null, "2099-03");
    await core.reserveCredits(b, 50, null, "2099-03"); // repetição não duplica
    const s = Number((await db.query<{ reserved: number }>(`SELECT reserved FROM credit_budget_state WHERE cycle_key = '2099-03'`)).rows[0].reserved);
    const r = Number((await db.query<{ n: number }>(`SELECT SUM(credits_reserved) AS n FROM credit_reservations WHERE cycle_key = '2099-03'`)).rows[0].n);
    assert.equal(s, 150);
    assert.equal(r, 150);
  });
});

describe("dados de entrega", () => {
  test("a aquisição guarda os dados da linha por CNPJ, alinhados", async () => {
    const { order, evt } = await newPaidOrder(50, 200, "phone");
    await core.confirmOrderPaid(evt);
    const base = fakeProvider({ phone: 200 });
    const withItems = { async fetchPage(...a: Parameters<typeof base.fetchPage>) {
      const r = await base.fetchPage(...a);
      return { ...r, items: r.cnpjs.map((c) => ({ cnpj: c, companyName: `Empresa ${c.slice(-4)}`, phone: "41999990000" })) };
    } };
    const r = await core.runAcquisitionStep({ orderId: order.id, provider: withItems });
    assert.equal(r.status, "completed");
    const rows = (await db.query<{ cnpj: string; row_data: { companyName: string } }>(`SELECT cnpj, row_data FROM acquisition_order_items WHERE order_id = $1`, [order.id])).rows;
    assert.equal(rows.length, 50);
    assert.ok(rows.every((x) => x.row_data.companyName === `Empresa ${x.cnpj.slice(-4)}`));
  });
});

describe("achados da revisão das telas", () => {
  test("pago depois de cancelado vira divergência (reembolsa) e não adquire nada", async () => {
    const { order, evt } = await newPaidOrder(20, 100);
    await db.query(`UPDATE acquisition_orders SET status = 'failed', last_error = 'Cancelado pelo cliente.' WHERE id = $1`, [order.id]);
    assert.equal(await core.confirmOrderPaid(evt), "mismatch");
    const row = (await db.query<{ status: string; paid_at: string | null }>(`SELECT status, paid_at FROM acquisition_orders WHERE id = $1`, [order.id])).rows[0];
    assert.equal(row.status, "failed");
    assert.equal(row.paid_at, null);
  });
  test("reenvio do mesmo pedido reaproveita o pendente; limite de pedidos pendentes", async () => {
    const other = "44444444-4444-4444-4444-444444444444";
    await db.exec(`INSERT INTO users (id, email) VALUES ('${other}', 'd@x.test')`);
    const p = fakeProvider({ basic: 500, phone: 500, email: 500, complete: 500 });
    const q = await core.createQuote({ profileId: other, filters: { cnae: "8888881" }, provider: p, ttlHours: 24 });
    const a = await core.createOrderFromQuote({ profileId: other, quoteId: q.id, category: "basic", quantity: 100 });
    const b = await core.createOrderFromQuote({ profileId: other, quoteId: q.id, category: "basic", quantity: 100 });
    assert.equal(a.id, b.id, "mesmo pedido, sem segundo checkout");
    for (const quantity of [101, 102, 103, 104]) await core.createOrderFromQuote({ profileId: other, quoteId: q.id, category: "basic", quantity });
    await assert.rejects(core.createOrderFromQuote({ profileId: other, quoteId: q.id, category: "basic", quantity: 105 }), (e: any) => e.code === "rate_limited");
  });
  test("teto de quantidade por pedido no servidor", async () => {
    const p = fakeProvider({ basic: 90000, phone: 90000, email: 90000, complete: 90000 });
    const q = await core.createQuote({ profileId: USER, filters: { cnae: "7777771" }, provider: p, ttlHours: 24 });
    await assert.rejects(core.createOrderFromQuote({ profileId: USER, quoteId: q.id, category: "basic", quantity: 20001 }), (e: any) => e.code === "invalid_quantity");
  });
  test("pedido Base não persiste telefone/e-mail não comprados", async () => {
    const { order, evt } = await newPaidOrder(50, 200, "basic");
    await core.confirmOrderPaid(evt);
    const base = fakeProvider({ basic: 200 });
    const withItems = { async fetchPage(...a: Parameters<typeof base.fetchPage>) {
      const r = await base.fetchPage(...a);
      return { ...r, items: r.cnpjs.map((c) => ({ cnpj: c, companyName: "X", phone: "41999990000", email: "a@b.com" })) };
    } };
    await core.runAcquisitionStep({ orderId: order.id, provider: withItems });
    const rows = (await db.query<{ row_data: Record<string, unknown> }>(`SELECT row_data FROM acquisition_order_items WHERE order_id = $1`, [order.id])).rows;
    assert.equal(rows.length, 50);
    assert.ok(rows.every((r) => r.row_data.companyName === "X" && !("phone" in r.row_data) && !("email" in r.row_data)));
  });
});
