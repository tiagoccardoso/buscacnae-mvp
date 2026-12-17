# Histórico — catálogo próprio Receita Federal + MotherDuck (descontinuado)

**Status (2026-12-16): descontinuado.** A Casa dos Dados é o provedor cadastral principal. A base nacional própria está suspensa; Cloudflare R2 nunca foi ativado. Nada em `app/`, `lib/` ou `components/` depende de DuckDB/MotherDuck/R2.

## Resumo do experimento
- Pipeline `download → extract → transform → validate → upload` (Dados Abertos do CNPJ → Parquet ZSTD → DuckDB → MotherDuck), só estabelecimentos ativos.
- Recorte carregado: Paraná, competência 2026-12 (~2,05 mi de estabelecimentos) no banco remoto `buscacnae_dev` (~380 MiB).
- Código no histórico do Git (commit `d3fe119`, branch `feat/receita-federal-motherduck`). Removido da árvore de trabalho em 2026-12-16 (`scripts/receita-federal/` e `experimental/receita-federal-app/`); recuperável do histórico do Git.
- Lições: Parquet ordenado por `(uf, município, cnae, cnpj)` é rápido; CNPJ sempre texto; custo operacional e validação de uso comercial do plano gratuito não compensaram.

## Se for retomar
Reaproveite os scripts do histórico do Git, recrie `.venv` (`pip install duckdb pyarrow requests psutil`) e use variáveis `MOTHERDUCK_TOKEN`/`MOTHERDUCK_RO_TOKEN` apenas no ambiente (nunca versionadas).

## Recursos fora do repositório (não removidos automaticamente)
Banco MotherDuck `buscacnae_dev`; tokens MotherDuck; token Cloudflare `buscacnae-r2-setup` (revogar); dados brutos locais em `C:\dev\receita-federal-data`.
