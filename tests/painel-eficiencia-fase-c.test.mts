import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

delete process.env.DATABASE_URL;
const { setQueryExecutorForTests } = await import("../lib/db.ts");
const eff = await import("../lib/admin/efficiency.ts");
const { evaluateAlerts } = await import("../lib/admin/alerts.ts");
const settings = await import("../lib/settings/platform-settings.ts");
const core = await import("../lib/acquisition/core.ts");
const save = await import("../lib/admin/settings-save.ts");

const ROOT = join(import.meta.dirname, "..");
let db: PGlite;
const USER = randomUUID();

before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`CREATE TABLE users (id UUID PRIMARY KEY, email TEXT, is_active BOOLEAN DEFAULT TRUE); INSERT INTO users (id, email) VALUES ('${USER}', 'a@x.test');`);
  await db.exec(readFileSync(join(ROOT, "sql/neon_platform_admin.sql"), "utf8").replace("REFERENCES users(id) ON DELETE CASCADE", ""));
  await db.exec(readFileSync(join(ROOT, "sql/neon_api_consumption.sql"), "utf8"));
  await db.exec(readFileSync(join(ROOT, "sql/neon_acquisition_orders.sql"), "utf8"));
  setQueryExecutorForTests({
    async query(text, params) { return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows; },
    async transaction() { return []; }
  });
});
after(() => setQueryExecutorForTests(null));

const since = new Date(Date.now() - 30 * 86_400_000);

describe("uso por origem", () => {
  test("créditos = registros das pesquisas + 1 por detalhe; erro, vazio e cache não consomem", async () => {
    await db.exec(`INSERT INTO provider_usage_events (idempotency_key, provider, operation, status, quantity, unit, feature, reason) VALUES
      ('e1','casadosdados','search','ok',50,'row','quote','pre_payment_count'),
      ('e2','casadosdados','search','ok',0,'row','quote','pre_payment_count'),
      ('e3','casadosdados','search','error',0,'request','quote','pre_payment_count'),
      ('e4','casadosdados','detail','ok',1,'request','company_page','ficha_incompleta'),
      ('e5','casadosdados','detail','ok',1,'request','company_page','ficha_incompleta'),
      ('e6','casadosdados','detail','cache_hit',1,'request','company_page','ficha_incompleta'),
      ('e7','casadosdados','search','ok',200,'row','acquisition','post_payment_acquisition')`);
    const rows = (await eff.getUsageByOrigin("casadosdados", since)) ?? [];
    const by = Object.fromEntries(rows.map((r) => [`${r.feature}|${r.reason}`, r]));
    assert.equal(by["acquisition|post_payment_acquisition"].credits, 200);
    assert.equal(by["quote|pre_payment_count"].credits, 50);
    assert.equal(by["quote|pre_payment_count"].errors, 1);
    assert.equal(by["company_page|ficha_incompleta"].credits, 2);
    assert.equal(by["company_page|ficha_incompleta"].cacheHits, 1);
    assert.equal(rows[0].feature, "acquisition", "ordenado por créditos");
    const daily = await eff.getDailyCredits("casadosdados", since);
    assert.equal(daily.reduce((a, d) => a + d.credits, 0), 252);
  });
});

describe("funil e margem", () => {
  test("lê pedidos reais do banco e calcula conversão, reembolso e créditos por empresa", async () => {
    await db.exec(`INSERT INTO provider_usage_events (idempotency_key, provider, operation, status, quantity, unit, feature, reason) VALUES ('q-extra','casadosdados','search','ok',200,'row','quote','pre_payment_count')`);
    const mk = async (status: string, paid: boolean, qty: number, delivered: number, amount: number, refunded: number, used: number) => {
      const id = randomUUID();
      await db.query(
        `INSERT INTO acquisition_orders (id, profile_id, filter_snapshot, category, contracted_quantity, unit_amount_cents, amount_cents, status, delivered_count, refunded_cents, paid_at)
         VALUES ($1,$2,'{}'::jsonb,'basic',$3,5,$4,$5,$6,$7,${paid ? "NOW()" : "NULL"})`, [id, USER, qty, amount, status, delivered, refunded]);
      if (used > 0) await db.query(`INSERT INTO credit_reservations (order_id, cycle_key, credits_reserved, credits_used) VALUES ($1,'2099-01',$2,$3)`, [id, used + 10, used]);
    };
    await mk("completed", true, 100, 100, 500, 0, 100);
    await mk("partially_fulfilled", true, 100, 60, 500, 200, 60);
    await mk("pending_payment", false, 50, 0, 250, 0, 0);
    await mk("failed", false, 50, 0, 250, 0, 0); // checkout abandonado: não conta como falha de pedido pago
    // pago ANTES da janela: fora de receita/entrega/créditos
    const oldId = randomUUID();
    await db.query(`INSERT INTO acquisition_orders (id, profile_id, filter_snapshot, category, contracted_quantity, unit_amount_cents, amount_cents, status, delivered_count, refunded_cents, paid_at, created_at)
      VALUES ($1,$2,'{}'::jsonb,'basic',1000,5,5000,'completed',1000,0, NOW() - INTERVAL '90 days', NOW() - INTERVAL '90 days')`, [oldId, USER]);
    await db.query(`INSERT INTO credit_reservations (order_id, cycle_key, credits_reserved, credits_used) VALUES ($1,'2098-01',1100,1000)`, [oldId]);
    await db.exec(`INSERT INTO acquisition_quotes (profile_id, filter_snapshot, filter_hash, counts, counts_confirmed, expires_at) VALUES
      ('${USER}','{}'::jsonb,'a','{}'::jsonb,false,NOW()), ('${USER}','{}'::jsonb,'b','{}'::jsonb,false,NOW()), ('${USER}','{}'::jsonb,'c','{}'::jsonb,true,NOW()), ('${USER}','{}'::jsonb,'d','{}'::jsonb,false,NOW())`);
    const raw = await eff.getFunnelRaw(since, "2099-01");
    assert.ok(raw);
    assert.equal(raw.quotes, 4);
    assert.equal(raw.quotesUnconfirmed, 3);
    assert.equal(raw.quoteCredits, 250, "50 do teste anterior + 200");
    assert.equal(raw.paidOrders, 2);
    assert.equal(raw.grossCents, 1000);
    assert.equal(raw.refundedCents, 200);
    assert.equal(raw.delivered, 160);
    assert.equal(raw.creditsUsed, 160);
    assert.equal(raw.failedOrders, 0, "checkout abandonado não é pedido pago que falhou");
    assert.equal(raw.paidFromWindow, 2);
    
    const s = eff.summarizeFunnel(raw, 2); // 2 centavos por crédito
    assert.equal(s.conversion, 0.5);
    assert.equal(s.netCents, 800);
    assert.equal(s.refundRate, 0.2);
    assert.equal(s.creditsPerLead, 1);
    assert.equal(s.creditsPerLeadFull, (160 + 250) / 160);
    assert.equal(s.revenuePerLeadCents, 5);
    assert.ok(Math.abs((s.costPerLeadCents ?? 0) - 2 * (410 / 160)) < 1e-9);
    assert.ok(Math.abs((s.marginPctPerLead ?? 0) - ((5 - 2 * (410 / 160)) / 5) * 100) < 1e-9);
  });
  test("sem dados: nada de divisão por zero; custo desconhecido não inventa margem", () => {
    const empty = { paidFromWindow: 0, quoteCredits: 0, quotes: 0, quotesUnconfirmed: 0, orders: 0, paidOrders: 0, grossCents: 0, refundedCents: 0, delivered: 0, contracted: 0, failedOrders: 0, stalledOrders: 0, creditsUsed: 0, budgetReserved: null, byStatus: [] };
    const s = eff.summarizeFunnel(empty, null);
    assert.deepEqual([s.conversion, s.refundRate, s.creditsPerLead, s.marginPctPerLead], [null, null, null, null]);
    const noCost = eff.summarizeFunnel({ ...empty, grossCents: 500, delivered: 100, creditsUsed: 100 }, null);
    assert.equal(noCost.marginPctPerLead, null);
  });
  test("créditos evitados: detalhes + pesquisas evitadas × média de registros", () => {
    assert.equal(eff.estimateCreditsAvoided({ cacheHitsDetail: 10, cacheHitsSearch: 4, searchRows: 200, searchOk: 10 }), 90);
    assert.equal(eff.estimateCreditsAvoided({ cacheHitsDetail: 0, cacheHitsSearch: 5, searchRows: 0, searchOk: 0 }), 0);
  });
});

const base = { cycleDaysElapsed: 10, creditsUsed: null, creditsTotal: null, creditsProjected: null, marginPctPerLead: null, minMarginPct: 0, refundRate: null, refundVolume: 0, cacheHitRate: null, providerCalls: 0, errorRate: null, stalledOrders: 0, failedOrders: 0, budgetReserved: null, budgetLimit: null, quotesUnconfirmed: false };

describe("alertas", () => {
  test("sem dados nenhum alerta; limiares de crédito 50/70/85/95/100 com severidade crescente", () => {
    assert.deepEqual(evaluateAlerts(base), []);
    const sev = (used: number) => evaluateAlerts({ ...base, creditsUsed: used, creditsTotal: 1000 })[0]?.severity;
    assert.equal(sev(400), undefined);
    assert.equal(sev(500), "info");
    assert.equal(sev(700), "info");
    assert.equal(sev(850), "warning");
    assert.equal(sev(950), "critical");
    assert.equal(sev(1000), "critical");
  });
  test("margem negativa é crítica; abaixo do mínimo é aviso; acima não alerta", () => {
    assert.equal(evaluateAlerts({ ...base, marginPctPerLead: -5 })[0].severity, "critical");
    assert.equal(evaluateAlerts({ ...base, marginPctPerLead: 5, minMarginPct: 20 })[0].severity, "warning");
    assert.equal(evaluateAlerts({ ...base, marginPctPerLead: 30, minMarginPct: 20 }).length, 0);
  });
  test("pedidos parados e teto de reservas; volumes pequenos não geram ruído", () => {
    const a = evaluateAlerts({ ...base, stalledOrders: 2, budgetReserved: 900, budgetLimit: 1000, refundRate: 0.5, refundVolume: 2, errorRate: 0.9, providerCalls: 5 });
    assert.deepEqual(a.map((x) => x.id), ["stalled", "budget"].sort((x, y) => (x === "stalled" ? -1 : 1)));
    assert.equal(a[0].severity, "critical");
    assert.ok(!a.some((x) => x.id === "refunds" || x.id === "errors"), "amostra pequena não alerta");
  });
  test("projeção acima do plano e custo da contagem não validado", () => {
    const a = evaluateAlerts({ ...base, creditsUsed: 100, creditsTotal: 1000, creditsProjected: 1500, quotesUnconfirmed: true });
    assert.ok(a.some((x) => x.id === "credits-projection"));
    assert.ok(!evaluateAlerts({ ...base, cycleDaysElapsed: 1, creditsUsed: 100, creditsTotal: 1000, creditsProjected: 5000 }).some((x) => x.id === "credits-projection"), "1º dia: sem alerta de projeção");
    assert.ok(a.some((x) => x.id === "count-unconfirmed"));
  });
});

describe("configurações", () => {
  test("novas chaves validam faixa e inteiro; teto 0 = sem teto", () => {
    assert.equal(settings.validateSettingValue("limits.quotes_per_hour", "20"), 20);
    assert.throws(() => settings.validateSettingValue("limits.quotes_per_hour", "0"));
    assert.throws(() => settings.validateSettingValue("limits.quotes_per_hour", "2,5"));
    assert.equal(settings.validateSettingValue("budget.cycle_credit_limit", "0"), 0);
    assert.equal(settings.validateSettingValue("alerts.min_margin_percent", "-10"), -10);
    assert.throws(() => settings.validateSettingValue("alerts.min_margin_percent", "500"));
    assert.equal(settings.isSettingKey("limits.quotes_per_day"), true);
  });
  test("o valor gravado vale; valor inválido gravado por fora cai no padrão", async () => {
    settings.resetSettingsMemoForTests();
    await db.exec(`INSERT INTO platform_settings (key, value) VALUES ('limits.quotes_per_hour', '7'::jsonb), ('limits.quotes_per_day', '-3'::jsonb)`);
    assert.equal(await settings.getNumericSetting("limits.quotes_per_hour"), 7);
    assert.equal(await settings.getNumericSetting("limits.quotes_per_day"), 150);
  });
  test("o limite diário de orçamentos é aplicado", async () => {
    const buyer = randomUUID();
    await db.query(`INSERT INTO users (id, email) VALUES ($1, $2)`, [buyer, `${buyer}@x.test`]);
    const provider = { async fetchPage() { return { total: 10, cnpjs: ["1"], rows: 1 }; } };
    await core.createQuote({ profileId: buyer, filters: { cnae: "1000001" }, provider, ttlHours: 24, maxQuotesPerHour: 100, maxQuotesPerDay: 2 });
    await core.createQuote({ profileId: buyer, filters: { cnae: "1000002" }, provider, ttlHours: 24, maxQuotesPerHour: 100, maxQuotesPerDay: 2 });
    await assert.rejects(core.createQuote({ profileId: buyer, filters: { cnae: "1000003" }, provider, ttlHours: 24, maxQuotesPerHour: 100, maxQuotesPerDay: 2 }), (e: any) => e.code === "rate_limited");
  });
});

describe("gravação das configurações e leitura resiliente", () => {
  const ADMIN = USER;
  test("aceita milhar pt-BR e decimal; rejeita lixo", () => {
    assert.equal(settings.parseLocalizedNumber("1.000"), 1000);
    assert.equal(settings.parseLocalizedNumber("1.000,5"), 1000.5);
    assert.equal(settings.parseLocalizedNumber("2,5"), 2.5);
    assert.equal(settings.parseLocalizedNumber("2.5"), 2.5);
    assert.ok(Number.isNaN(settings.parseLocalizedNumber("abc")));
  });
  test("grava o valor e a auditoria juntos, com o valor anterior; restaurar apaga", async () => {
    // o executor de teste devolve [] em transaction(); aqui usa um executor que roda de verdade
    setQueryExecutorForTests({
      async query(text, params) { return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows; },
      async transaction(stmts: Array<{ text: string; params: unknown[] }>) {
        const out: unknown[] = [];
        await db.transaction(async (tx) => { for (const s of stmts) out.push((await tx.query(s.text, s.params)).rows); });
        return out;
      }
    } as never);
    settings.invalidateSettingsMemo();
    await save.applySettingChange({ actorUserId: ADMIN, key: "cache.search_ttl_hours", value: "48" });
    await save.applySettingChange({ actorUserId: ADMIN, key: "cache.search_ttl_hours", value: "72" });
    const row = (await db.query<{ value: unknown }>(`SELECT value FROM platform_settings WHERE key = 'cache.search_ttl_hours'`)).rows[0];
    assert.equal(Number(row.value), 72);
    const audits = (await db.query<{ details: { previous: unknown; value: unknown } }>(`SELECT details FROM admin_audit_logs WHERE action = 'setting.save' AND target_id = 'cache.search_ttl_hours' ORDER BY occurred_at, id`)).rows;
    assert.equal(audits.length, 2);
    assert.equal(Number(audits[1].details.previous), 48);
    assert.equal(Number(audits[1].details.value), 72);
    await save.applySettingChange({ actorUserId: ADMIN, key: "cache.search_ttl_hours", restore: true });
    assert.equal((await db.query(`SELECT 1 FROM platform_settings WHERE key = 'cache.search_ttl_hours'`)).rows.length, 0);
  });
  test("chave desconhecida e valor inválido não gravam nada nem auditam como ok", async () => {
    const before = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM admin_audit_logs`)).rows[0].n;
    await assert.rejects(save.applySettingChange({ actorUserId: ADMIN, key: "__proto__", value: "1" }), save.SettingsSaveError);
    await assert.rejects(save.applySettingChange({ actorUserId: ADMIN, key: "limits.quotes_per_hour", value: "9999" }), save.SettingsSaveError);
    await assert.rejects(save.applySettingChange({ actorUserId: ADMIN, key: "limits.quotes_per_hour", value: "1.000" }), save.SettingsSaveError, "1.000 = mil, acima do máximo");
    assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM admin_audit_logs`)).rows[0].n, before);
  });
  test("falha de leitura mantém o último valor bom (o teto não abre) e não fica em cache", async () => {
    await db.exec(`INSERT INTO platform_settings (key, value) VALUES ('budget.cycle_credit_limit', '500'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    settings.invalidateSettingsMemo();
    assert.equal(await settings.getNumericSetting("budget.cycle_credit_limit"), 500);
    let fail = true;
    setQueryExecutorForTests({
      async query(text, params) { if (fail) throw new Error("banco indisponível"); return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows; },
      async transaction() { return []; }
    } as never);
    settings.invalidateSettingsMemo();
    assert.equal(await settings.getNumericSetting("budget.cycle_credit_limit"), 500, "usa o último valor bom");
    fail = false;
    assert.equal(await settings.getNumericSetting("budget.cycle_credit_limit"), 500, "recuperou sem esperar o TTL");
  });
});
