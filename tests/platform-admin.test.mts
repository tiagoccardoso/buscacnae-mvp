import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

/** Administração da plataforma: isolamento da role, auditoria, registro de consumo (idempotente) e cálculos. */
delete process.env.DATABASE_URL;
const { setQueryExecutorForTests } = await import("../lib/db.ts");
const { isPlatformAdmin } = await import("../lib/admin/platform-admin.ts");
const { sanitizeAuditDetails, recordAdminAudit } = await import("../lib/admin/audit.ts");
const { recordProviderUsage } = await import("../lib/usage/record.ts");
const { runWithUsageContext } = await import("../lib/usage/context.ts");
const metrics = await import("../lib/admin/metrics.ts");

const ROOT = join(import.meta.dirname, "..");
const ADMIN = "aaaaaaaa-0000-4000-8000-00000000000a";
const COMMON = "bbbbbbbb-0000-4000-8000-00000000000b";
const INACTIVE = "cccccccc-0000-4000-8000-00000000000c";
let db: PGlite;

before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE TABLE users (id UUID PRIMARY KEY, email TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW());`);
  await db.exec(readFileSync(join(ROOT, "sql/neon_platform_admin.sql"), "utf8"));
  await db.exec(readFileSync(join(ROOT, "sql/neon_platform_admin.sql"), "utf8")); // idempotente
  await db.query(`INSERT INTO users (id, email, is_active) VALUES ($1,'admin@x.com',true),($2,'user@x.com',true),($3,'off@x.com',false)`, [ADMIN, COMMON, INACTIVE]);
  await db.query(`INSERT INTO platform_admins (user_id, granted_by) VALUES ($1,'teste'),($2,'teste')`, [ADMIN, INACTIVE]);
  setQueryExecutorForTests({
    async query(text, params) {
      return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows;
    },
    async transaction(queries) {
      const out: Record<string, unknown>[][] = [];
      for (const q of queries) out.push((await db.query<Record<string, unknown>>(q.text, q.params as unknown[])).rows);
      return out;
    }
  });
});
after(() => setQueryExecutorForTests(null));

describe("role platform_admin", () => {
  test("somente quem está em platform_admins, ativo e não revogado", async () => {
    assert.equal(await isPlatformAdmin(ADMIN), true);
    assert.equal(await isPlatformAdmin(COMMON), false, "usuário comum");
    assert.equal(await isPlatformAdmin(INACTIVE), false, "conta inativa não é admin");
    assert.equal(await isPlatformAdmin(null), false);
    assert.equal(await isPlatformAdmin("' OR 1=1 --"), false, "id malformado é negado antes do banco");
  });

  test("revogação tem efeito imediato", async () => {
    assert.equal(await isPlatformAdmin(ADMIN), true);
    await db.query(`UPDATE platform_admins SET revoked_at = NOW() WHERE user_id = $1`, [ADMIN]);
    assert.equal(await isPlatformAdmin(ADMIN), false);
    await db.query(`UPDATE platform_admins SET revoked_at = NULL WHERE user_id = $1`, [ADMIN]);
    assert.equal(await isPlatformAdmin(ADMIN), true);
  });

  test("falha de banco nega (fail closed)", async () => {
    setQueryExecutorForTests({
      async query() { throw new Error("banco fora"); },
      async transaction() { throw new Error("banco fora"); }
    });
    assert.equal(await isPlatformAdmin(ADMIN), false);
    setQueryExecutorForTests({
      async query(text, params) { return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows; },
      async transaction() { return []; }
    });
  });

  test("a role não vem de users.role, profiles nem do e-mail: só a tabela própria", () => {
    const source = readFileSync(join(ROOT, "lib/admin/platform-admin.ts"), "utf8");
    assert.match(source, /FROM platform_admins/);
    assert.equal(/\.role\b|ADMIN_EMAILS|cookies\(/.test(source), false);
  });
});

describe("proteção estática das superfícies administrativas", () => {
  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = join(dir, name);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
  }
  test("toda page, route e Server Action em app/admin chama requirePlatformAdmin/assertPlatformAdminForApi", () => {
    const files = walk(join(ROOT, "app/admin")).filter((f) => /(page|route|actions)\.(ts|tsx)$/.test(f));
    assert.ok(files.length >= 4);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      assert.match(source, /requirePlatformAdmin\(|assertPlatformAdminForApi\(/, `${file} sem checagem de admin`);
    }
  });
  test("o middleware exige sessão também em /admin", () => {
    assert.match(readFileSync(join(ROOT, "middleware.ts"), "utf8"), /\/admin\/:path\*/);
  });
  test("o link de administração só é montado para admin verificado no servidor", () => {
    const layout = readFileSync(join(ROOT, "app/dashboard/layout.tsx"), "utf8");
    assert.match(layout, /showAdmin=\{await isPlatformAdmin\(user\.id\)\}/);
  });
});

describe("auditoria", () => {
  test("segredos nunca são gravados e valores longos são cortados", () => {
    const out = sanitizeAuditDetails({ api_key: "x", Authorization: "Bearer y", senha: "z", plano: "p".repeat(500), ok: 1 });
    assert.deepEqual(Object.keys(out).sort(), ["ok", "plano"]);
    assert.equal((out.plano as string).length, 300);
  });
  test("grava a ação com resultado e alvo", async () => {
    await recordAdminAudit({ actorUserId: ADMIN, action: "teste.acao", targetType: "provider", targetId: "casadosdados", outcome: "denied", details: { token: "segredo", a: "b" } });
    const rows = (await db.query<{ action: string; outcome: string; details: Record<string, unknown> }>(`SELECT action, outcome, details FROM admin_audit_logs WHERE action = 'teste.acao'`)).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].outcome, "denied");
    assert.deepEqual(rows[0].details, { a: "b" });
  });
});

describe("registro de consumo", () => {
  test("idempotência: a mesma chave não conta duas vezes; tentativas distintas contam", async () => {
    await recordProviderUsage({ provider: "casadosdados", operation: "search", status: "ok", idempotencyKey: "k1" });
    await recordProviderUsage({ provider: "casadosdados", operation: "search", status: "ok", idempotencyKey: "k1" });
    await recordProviderUsage({ provider: "casadosdados", operation: "search", status: "error", attempt: 1, httpStatus: 429 });
    const total = (await db.query<{ n: string }>(`SELECT count(*) AS n FROM provider_usage_events`)).rows[0].n;
    assert.equal(Number(total), 2);
  });
  test("o contexto atribui o usuário e a funcionalidade, sem dados cadastrais", async () => {
    await runWithUsageContext({ profileId: COMMON, feature: "search" }, () => recordProviderUsage({ provider: "casadosdados", operation: "detail", status: "ok", durationMs: 120.4 }));
    const row = (await db.query<Record<string, unknown>>(`SELECT * FROM provider_usage_events WHERE profile_id = $1`, [COMMON])).rows[0];
    assert.equal(row.feature, "search");
    assert.equal(row.duration_ms, 120);
    assert.deepEqual(Object.keys(row).filter((k) => /key|token|payload|cnpj/i.test(k) && k !== "idempotency_key"), []);
  });
  test("tabela ausente (produção sem migração): pausa o registro e não repete a viagem ao banco", async () => {
    const { resetUsagePauseForTests, isMissingRelationError } = await import("../lib/usage/record.ts");
    assert.equal(isMissingRelationError({ code: "42P01" }), true);
    assert.equal(isMissingRelationError(new Error('relation "provider_usage_events" does not exist')), true);
    assert.equal(isMissingRelationError(new Error("outro erro")), false);
    let attempts = 0;
    setQueryExecutorForTests({ async query() { attempts += 1; throw Object.assign(new Error("relation does not exist"), { code: "42P01" }); }, async transaction() { return []; } });
    resetUsagePauseForTests();
    await recordProviderUsage({ provider: "casadosdados", operation: "search", status: "ok" });
    await recordProviderUsage({ provider: "casadosdados", operation: "search", status: "ok" });
    assert.equal(attempts, 1, "a segunda chamada não vai ao banco");
    resetUsagePauseForTests();
    setQueryExecutorForTests({
      async query(text, params) { return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows; },
      async transaction() { return []; }
    });
  });
  test("falha do banco nunca derruba a operação", async () => {
    setQueryExecutorForTests({ async query() { throw new Error("x"); }, async transaction() { return []; } });
    await assert.doesNotReject(() => recordProviderUsage({ provider: "casadosdados", operation: "search", status: "ok" }));
    setQueryExecutorForTests({
      async query(text, params) { return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows; },
      async transaction() { return []; }
    });
  });
  test("totais separam requisições, falhas e cache; créditos só são estimados com regra", async () => {
    await recordProviderUsage({ provider: "casadosdados", operation: "search", status: "cache_hit", fromCache: true });
    const totals = await metrics.getUsageTotals("casadosdados", new Date(Date.now() - 86_400_000));
    assert.ok(totals);
    assert.equal(totals!.searchOk, 1);
    assert.equal(totals!.searchError, 1);
    assert.equal(totals!.detailOk, 1);
    assert.equal(totals!.cacheHitsSearch, 1);
    assert.equal(metrics.estimateCredits(totals!, null), null, "sem regra: não inventa");
    assert.equal(metrics.estimateCredits(totals!, { creditsPerSearchRequest: 2, creditsPerDetailRequest: 5 }), 1 * 2 + 1 * 5);
  });
});

describe("classificação de operações", () => {
  test("endpoints reais: /v5/cnpj/pesquisa é pesquisa; /v4/cnpj/{cnpj} é detalhe", async () => {
    const { operationFromPath } = await import("../lib/usage/record.ts");
    assert.equal(operationFromPath("/v5/cnpj/pesquisa", "POST"), "search");
    assert.equal(operationFromPath("/v4/cnpj/12345678000190", "GET"), "detail");
  });
});

describe("cálculos", () => {
  test("ciclo de cobrança e projeção", () => {
    const b = metrics.billingCycleBounds(10, new Date(Date.UTC(2026, 11, 14)))!;
    assert.equal(b.start.toISOString().slice(0, 10), "2026-12-10");
    assert.equal(b.end.toISOString().slice(0, 10), "2027-01-10");
    const before = metrics.billingCycleBounds(20, new Date(Date.UTC(2026, 11, 14)))!;
    assert.equal(before.start.toISOString().slice(0, 10), "2026-11-20");
    assert.equal(metrics.billingCycleBounds(31, new Date(Date.UTC(2027, 1, 15)))!.start.toISOString().slice(0, 10), "2027-01-31");
    assert.equal(metrics.billingCycleBounds(null), null);
    assert.equal(metrics.projectCycleCredits(100, 10, 30), 300);
    assert.equal(metrics.projectCycleCredits(null, 10, 30), null);
  });
  test("taxa de aproveitamento do cache", () => {
    assert.equal(metrics.cacheHitRate({ searchOk: 1, detailOk: 1, cacheHitsSearch: 1, cacheHitsDetail: 1 }), 0.5);
    assert.equal(metrics.cacheHitRate({ searchOk: 0, detailOk: 0, cacheHitsSearch: 0, cacheHitsDetail: 0 }), null);
  });
});
