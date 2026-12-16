import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

delete process.env.DATABASE_URL;
const { setQueryExecutorForTests } = await import("../lib/db.ts");
const metrics = await import("../lib/admin/metrics.ts");
const { recordProviderUsage } = await import("../lib/usage/record.ts");

const ROOT = join(import.meta.dirname, "..");
const U1 = "aaaaaaaa-0000-4000-8000-00000000000a";
const U2 = "bbbbbbbb-0000-4000-8000-00000000000b";
let db: PGlite;

before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`CREATE TABLE users (id UUID PRIMARY KEY, name TEXT, email TEXT, password_hash TEXT, is_active BOOLEAN DEFAULT TRUE, email_verified BOOLEAN DEFAULT FALSE, last_login_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE search_access_orders (id SERIAL, total_amount_cents INT, currency TEXT, status TEXT, paid_at TIMESTAMPTZ, stripe_checkout_session_id TEXT);
    CREATE TABLE search_access_bulk_orders (id SERIAL, total_amount_cents INT, currency TEXT, status TEXT, paid_at TIMESTAMPTZ, stripe_checkout_session_id TEXT);
    CREATE TABLE search_ai_format_orders (id SERIAL, amount_cents INT, currency TEXT, status TEXT, paid_at TIMESTAMPTZ);`);
  await db.exec(readFileSync(join(ROOT, "sql/neon_platform_admin.sql"), "utf8").replace("REFERENCES users(id) ON DELETE CASCADE", ""));
  await db.query(`INSERT INTO users (id,name,email,password_hash) VALUES ($1,'Ana','ana@x.com','HASH-SECRETO'),($2,'Beto','beto@x.com','HASH-SECRETO-2')`, [U1, U2]);
  await db.query(`INSERT INTO platform_admins (user_id, granted_by) VALUES ($1,'t')`, [U1]);
  await db.exec(`INSERT INTO search_access_orders (total_amount_cents,currency,status,paid_at) VALUES (1000,'brl','paid',NOW()),(500,'brl','pending',NOW()),(700,'usd','paid',NOW()),(300,'brl','paid',NOW() - interval '90 days');
    INSERT INTO search_access_bulk_orders (total_amount_cents,currency,status,paid_at,stripe_checkout_session_id) VALUES (2500,'brl','paid',NOW(),'cs_lote');
    INSERT INTO search_access_orders (total_amount_cents,currency,status,paid_at,stripe_checkout_session_id) VALUES (1500,'brl','paid',NOW(),'cs_lote'),(1000,'brl','paid',NOW(),'cs_lote');
    INSERT INTO search_ai_format_orders (amount_cents,currency,status,paid_at) VALUES (400,'brl','paid',NOW())`);
  setQueryExecutorForTests({
    async query(text, params) { return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows; },
    async transaction(queries) {
      const out: Record<string, unknown>[][] = [];
      for (const q of queries) out.push((await db.query<Record<string, unknown>>(q.text, q.params as unknown[])).rows);
      return out;
    }
  });
});
after(() => setQueryExecutorForTests(null));

describe("financeiro", () => {
  test("receita bruta soma só pedidos pagos em BRL dentro do período", async () => {
    const r = await metrics.getRevenueSummary(new Date(Date.now() - 30 * 86_400_000));
    assert.ok(r);
    assert.equal(r!.grossCents, 1000 + 2500 + 400, "filhos do lote não contam de novo");
    assert.equal(r!.paidCount, 3);
  });
  test("margem de contribuição só existe com custo estimável", () => {
    assert.equal(metrics.estimateUnitCostCents(null), null);
    assert.equal(metrics.estimateUnitCostCents({ monthlyFeeCents: 10000, creditsTotal: 1000 }), 10);
    assert.equal(metrics.contributionMargin(3900, null, 10), null);
    const m = metrics.contributionMargin(3900, 100, 10)!;
    assert.equal(m.costCents, 1000);
    assert.equal(m.marginCents, 2900);
  });
  test("alertas 50/70/85/95/100", () => {
    assert.equal(metrics.creditAlertLevel(49, 100), null);
    assert.equal(metrics.creditAlertLevel(50, 100), 50);
    assert.equal(metrics.creditAlertLevel(86, 100), 85);
    assert.equal(metrics.creditAlertLevel(100, 100), 100);
    assert.equal(metrics.creditAlertLevel(150, 100), 100);
    assert.equal(metrics.creditAlertLevel(10, null), null);
  });
  test("tokens de IA são somados a partir dos eventos", async () => {
    await recordProviderUsage({ provider: "openai", operation: "response", status: "ok", quantity: 1200, unit: "token" });
    await recordProviderUsage({ provider: "openai", operation: "response", status: "error", httpStatus: 500 });
    const t = await metrics.getTokenUsage(new Date(Date.now() - 86_400_000));
    assert.equal(t!.tokens, 1200);
    assert.equal(t!.callsError, 1);
    assert.equal(t!.callsOk, 1, "conta chamadas, não tokens");
  });
});

describe("usuários", () => {
  test("lista sem hash de senha, com busca e marca administradores", async () => {
    const all = await metrics.listUsers({});
    assert.equal(all!.total, 2);
    assert.equal(JSON.stringify(all).includes("HASH-SECRETO"), false);
    assert.equal(all!.rows.find((u) => u.id === U1)!.isPlatformAdmin, true);
    assert.equal(all!.rows.find((u) => u.id === U2)!.isPlatformAdmin, false);
    const found = await metrics.listUsers({ query: "beto" });
    assert.deepEqual(found!.rows.map((u) => u.id), [U2]);
    const wildcard = await metrics.listUsers({ query: "%" });
    assert.equal(wildcard!.total, 0, "curingas são escapados");
    const beyond = await metrics.listUsers({ page: 50 });
    assert.equal(beyond!.rows.length, 0);
    assert.equal(beyond!.total, 2, "total independe da página");
  });
});

describe("integrações", () => {
  test("informa só se está configurada, nunca o valor", () => {
    const list = metrics.getIntegrationReadiness({ OPENAI_API_KEY: "sk-segredo", STRIPE_SECRET_KEY: "sk_x" });
    assert.equal(JSON.stringify(list).includes("sk-segredo"), false);
    assert.equal(list.find((i) => i.name.includes("OpenAI"))!.configured, true);
    assert.equal(list.find((i) => i.name.includes("Stripe"))!.configured, false, "falta o segredo do webhook");
  });
});
