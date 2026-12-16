import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

/**
 * LINHA DE BASE SIMULADA (mocks; nenhum crédito real é gasto). Conta requisições HTTP ao fornecedor por cenário.
 * Não é consumo real nem economia confirmada: créditos por requisição dependem do contrato (não confirmado).
 */
process.env.CASA_DOS_DADOS_API_KEY = "test-key";
process.env.DATABASE_URL = "postgresql://u:p@localhost.invalid/db";
process.env.CASA_DOS_DADOS_TIMEOUT_MS = "1000";
delete process.env.DISCOVERY_MAX_RESULTS;

let posts = 0;
let gets = 0;
let seq = 20000000000000;
let totalAvailable = 0;
let failWith: number | null = null;

function cnpj() {
  seq += 1;
  return String(seq);
}
(globalThis as any).fetch = async (_url: string, init: any = {}) => {
  if (failWith) { posts += 1; return new Response("", { status: failWith }); }
  if ((init.method ?? "GET") === "POST") {
    posts += 1;
    const body = JSON.parse(init.body);
    const limit = Number(body.limite ?? 50);
    const page = Number(body.pagina ?? 1);
    const remaining = Math.max(0, totalAvailable - (page - 1) * limit);
    const count = Math.min(limit, remaining);
    const rows = Array.from({ length: count }, () => ({ cnpj: cnpj(), razao_social: "EMPRESA", situacao_cadastral: "ATIVA" }));
    return new Response(JSON.stringify({ total: totalAvailable, cnpjs: rows }), { status: 200, headers: { "content-type": "application/json" } });
  }
  gets += 1;
  return new Response(JSON.stringify({ cnpj: String(seq), razao_social: "EMPRESA", contato_telefonico: [], contato_email: [] }), { status: 200, headers: { "content-type": "application/json" } });
};

const mod = await import("../lib/discovery/providers/casadosdados.ts");
const base = { profileId: "p", cnae: "4781-4/00", stateCode: "PR", cityName: "" };

beforeEach(() => { posts = 0; gets = 0; failWith = null; mod.resetCasaDosDadosBreakerForTests(); });

const EXPECTED: Record<number, { posts: number; gets: number }> = { 100: { posts: 2, gets: 100 }, 1000: { posts: 20, gets: 1000 }, 5000: { posts: 20, gets: 1000 } };

for (const available of [100, 1000, 5000]) {
  test(`baseline simulado: pesquisa com ${available} empresas disponíveis (antes do pagamento)`, async () => {
    totalAvailable = available;
    const out = await mod.searchWithCasaDosDados(base);
    const fetched = out.normalized.length;
    console.log(`BASELINE pesquisa disponivel=${available} retornadas=${fetched} POST=${posts} GET_detalhe=${gets} total_requisicoes=${posts + gets}`);
    assert.equal(posts, EXPECTED[available].posts, "pesquisas (páginas)");
    assert.equal(gets, EXPECTED[available].gets, "detalhes (um por empresa, teto de 1.000)");
    assert.equal(fetched, Math.min(available, 1000));
  });
}

test("fase A: fornecedor indisponível (503) gera 1 requisição por tentativa (antes: 3, conforme a política de retry anterior)", async () => {
  failWith = 503;
  await assert.rejects(mod.searchWithCasaDosDados(base));
  console.log(`BASELINE falha-503 requisicoes=${posts + gets}`);
  assert.equal(posts + gets, 1);
});
