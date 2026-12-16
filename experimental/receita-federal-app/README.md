# Integração Receita Federal (experimental, fora do build de produção)

Decisão (2026-12): a Casa dos Dados segue como provedor cadastral; MotherDuck e Cloudflare R2 foram descontinuados
para produção. Este diretório preserva o código do provedor `receita_federal`, o painel de teste e os testes, como referência
para estudos locais. Os arquivos terminam em `.txt` para não serem compilados. O patch `alteracoes-rastreadas.patch` contém as
mudanças em service/env/types/persistence/db-client. Os scripts Python seguem em `scripts/receita-federal/` (uso local, DuckDB/Parquet).
Para reativar: aplicar o patch (`git apply`), restaurar os arquivos removendo `.txt` e instalar `@duckdb/node-api`.
