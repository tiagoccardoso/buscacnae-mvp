import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Confidencialidade do fornecedor de dados: o nome comercial não pode aparecer em textos voltados ao cliente
 * (UI, erros, exportações, prompts da IA). Comentários de código e identificadores internos (módulo `casadosdados`) são permitidos.
 * A área /admin é interna e fica de fora.
 */
const ROOT = join(import.meta.dirname, "..");
const SCAN = ["app", "components", "lib/ai", "lib/analytics", "lib/search", "lib/establishment-detail-sections.ts"];
const IGNORE = [/^app[\\/]admin[\\/]/, /^app[\\/]dev[\\/]/, /^app[\\/]api[\\/]dev[\\/]/];
const NAME = /casa\s+dos\s+dados/i;

function walk(path: string): string[] {
  const stat = statSync(path);
  if (!stat.isDirectory()) return [path];
  return readdirSync(path).flatMap((name) => walk(join(path, name)));
}

function codeLines(source: string) {
  let inBlock = false;
  return source.split(/\r?\n/).map((line, index) => ({ line, number: index + 1 })).filter(({ line }) => {
    const trimmed = line.trim();
    if (inBlock) {
      if (trimmed.includes("*/")) inBlock = false;
      return false;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlock = true;
      return false;
    }
    return !(trimmed.startsWith("//") || trimmed.startsWith("*"));
  });
}

test("nenhum texto voltado ao cliente cita o nome do fornecedor de dados", () => {
  const offenders: string[] = [];
  for (const entry of SCAN) {
    for (const file of walk(join(ROOT, entry))) {
      if (!/\.(ts|tsx)$/.test(file)) continue;
      const relative = file.slice(ROOT.length + 1);
      if (IGNORE.some((pattern) => pattern.test(relative))) continue;
      for (const { line, number } of codeLines(readFileSync(file, "utf8"))) {
        if (NAME.test(line)) offenders.push(`${relative}:${number}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("a ficha da empresa não exibe o JSON bruto do fornecedor", () => {
  const source = readFileSync(join(ROOT, "components/establishment-details.tsx"), "utf8");
  assert.equal(/safeJsonStringify\(rawJsonPayload/.test(source), false);
  assert.equal(/Dados brutos/.test(source), false);
});
