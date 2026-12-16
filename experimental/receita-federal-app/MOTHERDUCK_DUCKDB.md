# MotherDuck + DuckDB (preparação)

Estado: preparação. Banco `buscacnae_dev` criado e vazio; nenhuma base da Receita Federal importada; Neon, Casa dos Dados e produção intactos.

Arquitetura-alvo: MotherDuck (catálogo) · DuckDB (processamento) · Parquet (armazenamento/importação) · Neon (operacional) · Vercel (hospedagem) · GitHub Actions (futuras cargas).

Credenciais: apenas por variáveis de ambiente `MOTHERDUCK_TOKEN` (leitura/escrita) e `MOTHERDUCK_RO_TOKEN` (somente leitura, MCP). Nunca versionar valores.

Plano gratuito (Lite): 10 GB de armazenamento e 10 h de computação por mês; confirmar termos de uso comercial antes de produção.
