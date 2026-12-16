import { describe, test } from "node:test";
import assert from "node:assert/strict";

const { buildQuoteFilters, buildDeliveryCsv, deliveryColumns } = await import("../lib/acquisition/filters.ts");

const base = {
  cnae: "4781-4/00", stateCode: "pr", cityName: "", citySelection: "", stateWide: true, companySizes: [],
  simplesOnly: false, capitalSocialMin: null, capitalSocialMax: null, activityStartYear: null, activityStartYearExact: false
};

describe("filtros da compra por cotação", () => {
  test("aceita um CNAE, um estado e busca estadual; remove máscara", () => {
    const r = buildQuoteFilters(base);
    assert.equal(r.ok, true);
    if (r.ok) assert.deepEqual([r.filters.cnae, r.filters.stateCode, r.filters.cityName], ["4781400", "PR", ""]);
  });
  test("exige cidade quando não é busca estadual; aceita uma cidade e rejeita várias", () => {
    assert.equal(buildQuoteFilters({ ...base, stateWide: false }).ok, false);
    const one = buildQuoteFilters({ ...base, stateWide: false, citySelection: JSON.stringify([{ cityName: "Curitiba", stateCode: "PR" }]) });
    assert.equal(one.ok && one.filters.cityName, "Curitiba");
    const many = buildQuoteFilters({ ...base, stateWide: false, citySelection: JSON.stringify([{ cityName: "A", stateCode: "PR" }, { cityName: "B", stateCode: "PR" }]) });
    assert.equal(many.ok, false);
    const wrongState = buildQuoteFilters({ ...base, stateWide: false, citySelection: JSON.stringify([{ cityName: "Santos", stateCode: "SP" }]) });
    assert.equal(wrongState.ok, false);
  });
  test("rejeita vários CNAEs/estados e CNAE inválido", () => {
    assert.equal(buildQuoteFilters({ ...base, cnae: "4781400\n4782201" }).ok, false);
    assert.equal(buildQuoteFilters({ ...base, stateCode: "PR\nSP" }).ok, false);
    assert.equal(buildQuoteFilters({ ...base, cnae: "123" }).ok, false);
    assert.equal(buildQuoteFilters({ ...base, stateCode: "" }).ok, false);
  });
  test("normaliza capital invertido e ano inválido; contato por e-mail/telefone não é filtro", () => {
    const r = buildQuoteFilters({ ...base, capitalSocialMin: 500, capitalSocialMax: 100, activityStartYear: 1800 });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.deepEqual([r.filters.capitalSocialMin, r.filters.capitalSocialMax, r.filters.activityStartYear], [100, 500, null]);
      assert.equal("requireEmail" in r.filters || "requirePhone" in r.filters, false);
    }
  });
  test("mesmo recorte gera o mesmo conjunto de filtros (chave de cache estável)", async () => {
    const { hashFilters } = await import("../lib/acquisition/core.ts");
    const a = buildQuoteFilters({ ...base, companySizes: ["ME", "EPP"] });
    const b = buildQuoteFilters({ ...base, companySizes: ["EPP", "ME"] });
    assert.equal(a.ok && b.ok && hashFilters(a.filters) === hashFilters(b.filters), true);
  });
});

describe("CSV de entrega", () => {
  const rows = [{ cnpj: "11111111000191", row_data: { companyName: "Loja; \"A\"", phone: "41999990000", email: "=cmd@x.com", cityName: "Curitiba" } }];
  test("contatos só nas categorias que os incluem", () => {
    assert.equal(deliveryColumns("basic").some((c) => c.key === "phone" || c.key === "email"), false);
    assert.equal(deliveryColumns("phone").some((c) => c.key === "phone"), true);
    assert.equal(deliveryColumns("phone").some((c) => c.key === "email"), false);
    assert.equal(deliveryColumns("email").some((c) => c.key === "email"), true);
    const complete = deliveryColumns("complete").map((c) => c.key);
    assert.ok(complete.includes("phone") && complete.includes("email"));
  });
  test("Base não vaza telefone/e-mail mesmo que existam nos dados", () => {
    const csv = buildDeliveryCsv("basic", rows);
    assert.equal(csv.includes("41999990000"), false);
    assert.equal(csv.includes("cmd@x.com"), false);
    assert.ok(csv.includes("11111111000191"));
  });
  test("escapa aspas/separador e neutraliza fórmulas", () => {
    const csv = buildDeliveryCsv("complete", rows);
    assert.ok(csv.includes('"Loja; ""A"""'));
    assert.ok(csv.includes("'=cmd@x.com"));
    assert.ok(csv.startsWith("﻿"));
    assert.equal(csv.split("\r\n").length, 3);
  });
});

describe("CSV: telefones e fórmulas", () => {
  test("telefone com + não é desfigurado; fórmulas continuam neutralizadas", () => {
    const csv = buildDeliveryCsv("complete", [{ cnpj: "1", row_data: { phone: "+55 41 99999-0000", email: "-1+1@x.com", companyName: "=SOMA(A1)" } }]);
    assert.ok(csv.includes("+55 41 99999-0000"));
    assert.ok(!csv.includes("'+55"));
    assert.ok(csv.includes("'-1+1@x.com"));
    assert.ok(csv.includes("'=SOMA(A1)"));
  });
});
