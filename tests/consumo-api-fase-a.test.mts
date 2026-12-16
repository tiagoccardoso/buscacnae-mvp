import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

delete process.env.DATABASE_URL;
delete process.env.DISCOVERY_CACHE_TTL_HOURS;
const { setQueryExecutorForTests } = await import("../lib/db.ts");
const { acquireProviderLease, releaseProviderLease } = await import("../lib/usage/lease.ts");
const settings = await import("../lib/settings/platform-settings.ts");
const { rollupProviderUsage } = await import("../lib/usage/rollup.ts");
const { recordProviderUsage } = await import("../lib/usage/record.ts");
const { runWithUsageContext } = await import("../lib/usage/context.ts");

const ROOT = join(import.meta.dirname, "..");
let db: PGlite;

function install(failing = false) {
  setQueryExecutorForTests({
    async query(text, params) {
      if (failing) throw new Error("banco fora");
      return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows;
    },
    async transaction() { return []; }
  });
}

before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`CREATE TABLE users (id UUID PRIMARY KEY, email TEXT, is_active BOOLEAN DEFAULT TRUE);`);
  await db.exec(readFileSync(join(ROOT, "sql/neon_platform_admin.sql"), "utf8").replace("REFERENCES users(id) ON DELETE CASCADE", ""));
  const consumo = readFileSync(join(ROOT, "sql/neon_api_consumption.sql"), "utf8");
  await db.exec(consumo);
  await db.exec(consumo); // idempotente
  install();
});
after(() => setQueryExecutorForTests(null));

describe("trava de deduplicação entre instâncias", () => {
  test("só uma instância assume a trava; liberar permite a próxima", async () => {
    const a = await acquireProviderLease("search:k1", 60_000);
    const b = await acquireProviderLease("search:k1", 60_000);
    assert.equal(a.acquired, true);
    assert.equal(b.acquired, false);
    assert.equal(b.degraded, false);
    await releaseProviderLease(b); // quem não é dono não libera
    assert.equal((await acquireProviderLease("search:k1", 60_000)).acquired, false);
    await releaseProviderLease(a);
    assert.equal((await acquireProviderLease("search:k1", 60_000)).acquired, true);
  });
  test("trava vencida (função interrompida) pode ser assumida", async () => {
    await acquireProviderLease("search:k2", 60_000);
    await db.query(`UPDATE provider_request_leases SET expires_at = NOW() - interval '1 second' WHERE lease_key = 'search:k2'`);
    assert.equal((await acquireProviderLease("search:k2", 60_000)).acquired, true);
  });
  test("chaves diferentes não se bloqueiam", async () => {
    assert.equal((await acquireProviderLease("search:x", 60_000)).acquired, true);
    assert.equal((await acquireProviderLease("search:y", 60_000)).acquired, true);
  });
  test("banco indisponível: segue sem trava (degradado), nunca lança erro", async () => {
    install(true);
    const lease = await acquireProviderLease("search:z", 60_000);
    assert.equal(lease.acquired, false);
    assert.equal(lease.degraded, true);
    await assert.doesNotReject(() => releaseProviderLease(lease));
    install();
  });
});

describe("configurações administráveis", () => {
  test("padrão preserva o comportamento anterior (24 h) e usa o env quando houver", async () => {
    settings.resetSettingsMemoForTests();
    assert.equal(await settings.getNumericSetting("cache.search_ttl_hours"), 24);
    process.env.DISCOVERY_CACHE_TTL_HOURS = "12";
    settings.resetSettingsMemoForTests();
    assert.equal(await settings.getNumericSetting("cache.search_ttl_hours"), 12);
    delete process.env.DISCOVERY_CACHE_TTL_HOURS;
  });
  test("valor do banco prevalece; inválido é ignorado", async () => {
    await db.query(`INSERT INTO platform_settings (key, value) VALUES ('cache.search_ttl_hours', '48'), ('cache.company_ttl_days', '99999')`);
    settings.resetSettingsMemoForTests();
    assert.equal(await settings.getNumericSetting("cache.search_ttl_hours"), 48);
    assert.equal(await settings.getNumericSetting("cache.company_ttl_days"), 30, "fora da faixa: volta ao padrão");
    const list = await settings.listEffectiveSettings();
    assert.equal(list.find((s) => s.key === "cache.search_ttl_hours")!.custom, true);
  });
  test("validação rejeita valores fora da faixa ou não inteiros", () => {
    assert.throws(() => settings.validateSettingValue("cache.search_ttl_hours", 0));
    assert.throws(() => settings.validateSettingValue("cache.search_ttl_hours", 1.5));
    assert.throws(() => settings.validateSettingValue("cache.search_ttl_hours", "abc"));
    assert.equal(settings.validateSettingValue("cache.search_ttl_hours", "72"), 72);
    assert.equal(settings.isSettingKey("cache.search_ttl_hours"), true);
    assert.equal(settings.isSettingKey("../etc"), false);
  });
});

describe("atribuição e agregação do consumo", () => {
  test("a dimensão motivo é preservada no agregado diário", async () => {
    await db.exec(`DELETE FROM provider_usage_events; DELETE FROM provider_usage_daily`);
    await db.exec(`INSERT INTO provider_usage_events (idempotency_key, occurred_at, provider, operation, status, quantity, feature, reason) VALUES
      ('m1', NOW() - interval '60 days', 'casadosdados', 'search', 'ok', 1, 'search', 'pre_payment_search'),
      ('m2', NOW() - interval '60 days', 'casadosdados', 'search', 'ok', 1, 'search', 'ficha_incompleta')`);
    await rollupProviderUsage();
    const reasons = (await db.query<{ reason: string }>(`SELECT reason FROM provider_usage_daily ORDER BY reason`)).rows.map((r) => r.reason);
    assert.deepEqual(reasons, ["ficha_incompleta", "pre_payment_search"]);
    await db.exec(`DELETE FROM provider_usage_daily`);
  });
  test("o motivo do contexto é gravado junto da funcionalidade", async () => {
    await runWithUsageContext({ feature: "map_area_search", reason: "pre_payment_search" }, () =>
      recordProviderUsage({ provider: "casadosdados", operation: "search", status: "ok" }));
    const row = (await db.query<Record<string, unknown>>(`SELECT feature, reason FROM provider_usage_events ORDER BY id DESC LIMIT 1`)).rows[0];
    assert.equal(row.feature, "map_area_search");
    assert.equal(row.reason, "pre_payment_search");
  });
  test("agregação diária: compacta antigos, preserva recentes e não conta em dobro", async () => {
    await db.exec(`DELETE FROM provider_usage_events`);
    await db.exec(`INSERT INTO provider_usage_events (idempotency_key, occurred_at, provider, operation, status, quantity, duration_ms, from_cache, feature) VALUES
      ('o1', NOW() - interval '60 days', 'casadosdados', 'search', 'ok', 1, 100, false, 'search'),
      ('o2', NOW() - interval '60 days', 'casadosdados', 'search', 'ok', 1, 300, false, 'search'),
      ('o3', NOW() - interval '60 days', 'casadosdados', 'detail', 'cache_hit', 5, NULL, true, NULL),
      ('r1', NOW() - interval '2 days',  'casadosdados', 'search', 'ok', 1, 50, false, 'search')`);
    const first = await rollupProviderUsage();
    assert.equal(first.rolledUpEvents, 3);
    const second = await rollupProviderUsage();
    assert.equal(second.rolledUpEvents, 0, "idempotente");
    // Novo evento antigo no MESMO grupo: o total informado conta só o que foi movido agora.
    await db.exec(`INSERT INTO provider_usage_events (idempotency_key, occurred_at, provider, operation, status, quantity, duration_ms, from_cache, feature, reason)
      VALUES ('o4', NOW() - interval '60 days', 'casadosdados', 'search', 'ok', 1, 10, false, 'search', NULL)`);
    assert.equal((await rollupProviderUsage()).rolledUpEvents, 1);
    const raw = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM provider_usage_events`)).rows[0].n);
    assert.equal(raw, 1, "só o recente permanece");
    const search = (await db.query<Record<string, unknown>>(`SELECT events, quantity, duration_ms_total FROM provider_usage_daily WHERE operation = 'search'`)).rows[0];
    assert.equal(Number(search.events), 3, "2 anteriores + 1 posterior no mesmo grupo");
    assert.equal(Number(search.duration_ms_total), 410);
    const detail = (await db.query<Record<string, unknown>>(`SELECT quantity, from_cache FROM provider_usage_daily WHERE operation = 'detail'`)).rows[0];
    assert.equal(Number(detail.quantity), 5);
    assert.equal(detail.from_cache, true);
  });
});

describe("contabilização por registro retornado", () => {
  test("pesquisa registra os registros retornados (vazio = 0); erro registra 0; detalhe registra 1", async () => {
    process.env.CASA_DOS_DADOS_API_KEY = "k";
    process.env.DISCOVERY_PAGE_SIZE = "50";
    await db.exec(`DELETE FROM provider_usage_events`);
    const mod = await import("../lib/discovery/providers/casadosdados.ts");
    const original = globalThis.fetch;
    let mode: "rows" | "empty" | "error" = "rows";
    (globalThis as any).fetch = async (_url: string, init: any = {}) => {
      if (mode === "error") return new Response("", { status: 503 });
      if ((init.method ?? "GET") === "POST") {
        const cnpjs = mode === "empty" ? [] : [{ cnpj: "11111111000191" }, { cnpj: "22222222000191" }, { cnpj: "33333333000191" }];
        return new Response(JSON.stringify({ total: cnpjs.length, cnpjs }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ cnpj: "11111111000191", razao_social: "X" }), { status: 200, headers: { "content-type": "application/json" } });
    };
    try {
      const base = { profileId: "p", cnae: "4781-4/00", stateCode: "PR", cityName: "" };
      mod.resetCasaDosDadosBreakerForTests();
      await mod.searchWithCasaDosDados(base);
      mode = "empty";
      await mod.searchWithCasaDosDados(base);
      mode = "error";
      await assert.rejects(mod.searchWithCasaDosDados(base));
    } finally {
      (globalThis as any).fetch = original;
    }
    const rows = (await db.query<{ operation: string; status: string; quantity: number; unit: string }>(
      `SELECT operation, status, quantity, unit FROM provider_usage_events ORDER BY id`)).rows;
    const search = rows.filter((r) => r.operation === "search");
    assert.deepEqual(search.map((r) => [r.status, Number(r.quantity), r.unit]), [["ok", 3, "row"], ["ok", 0, "row"], ["error", 0, "request"]]);
    assert.equal(rows.filter((r) => r.operation === "detail" && r.status === "ok").every((r) => Number(r.quantity) === 1), true);
    assert.equal(rows.filter((r) => r.operation === "detail" && r.status === "ok").length, 3, "um detalhe por empresa da primeira pesquisa");
  });
  test("créditos estimados = registros × regra + detalhes × regra", async () => {
    const { estimateCredits } = await import("../lib/admin/metrics.ts");
    assert.equal(estimateCredits({ searchRows: 1000, detailOk: 1000 }, { creditsPerSearchRequest: 1, creditsPerDetailRequest: 1 }), 2000);
    assert.equal(estimateCredits({ searchRows: 1000, detailOk: 0 }, null), null);
  });
});

describe("validade da ficha da empresa", () => {
  test("detalhe dentro da validade não é consultado de novo, mesmo com poucos campos preenchidos", async () => {
    const { isDetailFresh, resolveCompanyProfile } = await import("../lib/company-profile.ts");
    const now = Date.parse("2026-12-16T12:00:00Z");
    const day = 86_400_000;
    assert.equal(isDetailFresh({ casadosdados_detalhe_em: "2026-12-10T00:00:00Z" }, 30 * day, now), true);
    assert.equal(isDetailFresh({ casadosdados_detalhe_em: "2026-10-01T00:00:00Z" }, 30 * day, now), false);
    assert.equal(isDetailFresh({ casadosdados_detalhe_em: "2026-12-10T00:00:00Z" }, undefined, now), false, "sem validade configurada nunca é fresco");
    assert.equal(isDetailFresh({}, 30 * day, now), false);
    let fetched = 0;
    const row = { cnpj: "11111111000191", provider_payload: { casadosdados_detalhe_em: "2026-12-10T00:00:00Z" } } as never;
    const out = await resolveCompanyProfile(row, async () => { fetched += 1; throw new Error("não deveria consultar"); }, undefined, { freshTtlMs: 30 * day, now });
    assert.equal(fetched, 0);
    assert.equal(out.refreshed, false);
  });
});
