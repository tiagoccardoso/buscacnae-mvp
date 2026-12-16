# Pipeline Receita Federal → MotherDuck

Infraestrutura própria de dados cadastrais a partir dos **Dados Abertos do CNPJ** (Receita Federal), carregada no MotherDuck.
Importa **somente estabelecimentos ativos** (`situacao_cadastral = '02'`) e as empresas/dimensões necessárias.
A Casa dos Dados continua sendo o provedor de produção; este catálogo é **experimental (dev/E2E)**.

> Estado atual (2026-12-14): competência `2026-12`, escopo **Paraná, ativos** (2.054.667 estabelecimentos) carregado em `buscacnae_dev`.
> **Importação nacional NÃO autorizada** — só rodar com autorização expressa.

## Fluxo

| Etapa | Comando | Resultado |
|---|---|---|
| 1. Baixar | `python download.py --competencia 2026-12` | ZIPs em `C:/dev/receita-federal-data/raw/<competência>` (retomada por `Range`, tamanho + `testzip`) |
| 2. Extrair | `python extract.py --competencia 2026-12` | CSV recodificados para UTF-8 (bytes C1 indefinidos → `?`, contados no log) |
| 3. Transformar | `python transform.py --competencia 2026-12 --uf PR --out pr_otimizado` | Parquet ZSTD‑9 só de ativos, ordenado `(uf, município, cnae, cnpj)` |
| 4. Validar | `python validate.py --competencia 2026-12 --out pr_otimizado` | duplicidade, formato do CNPJ, órfãos, nulos; **falha crítica = exit 1** |
| 5. Subir | `python upload.py --competencia 2026-12 --out pr_otimizado --escopo uf_PR_ativos --fresh --publish` | schema `rf_2026_12` + views publicadas em `main.*` + medição de armazenamento |

`--uf ALL` processa o país (**não executar sem autorização**). `--lookup-cnpjs arquivo.txt` gera `rf_situacao_referenciados.parquet`
com a situação de CNPJs referenciados por CRM/leads, mesmo inativos (para não tratar ausência como baixa).

Segredos: o pipeline lê `MOTHERDUCK_TOKEN` (**escrita**) do ambiente; o app usa só `MOTHERDUCK_RO_TOKEN` (leitura). Nada é impresso.
Ambiente local: `python -m venv .venv` e `pip install duckdb==2.0.1 pyarrow requests psutil` (a pasta `.venv/` é ignorada pelo git).

## Modelo no MotherDuck

- Schema por competência `rf_AAAA_MM`: `rf_estabelecimentos` (tipada, 1 linha por CNPJ ativo, `cnaes_sec INTEGER[]`), `rf_cnaes_secundarios` (índice relacional `cnae, uf, cnpj`), dimensões `rf_cnaes`, `rf_municipios`, `rf_naturezas`, `rf_portes`.
- `main.<tabela>`: **views** apontando para a competência publicada. Rollback = `python upload.py --competencia <anterior> --publish-only`.
- Controle: `main.rf_competencias`, `main.rf_importacoes` (cargas `em_andamento` há >30 min viram `interrompida`), `main.rf_metricas_armazenamento` (medições reais para o painel admin).
- `main.rf_catalogo_pesquisa`: view de compatibilidade (CNAE com 7 dígitos, `tem_telefone`, `tem_email`, `is_matriz`, …).

## Resultados medidos (Paraná, competência 2026-12)

| Cenário (local) | Tamanho | Observação |
|---|---|---|
| A: bruto, todas as situações, 44 colunas | 534,3 MB | p50 275 ms |
| B: só ativos | 335,9 MB | 2.054.667 de 5.098.137 (40,3 %) |
| E: tipado, Snappy, sem ordenação | 202,3 MB | |
| F: ordenado + ZSTD | 110,4 MB | p50 71 ms |
| **Final (`pr_otimizado`)**: Parquet | **125 MB** | inclui 4,9 M linhas de CNAE secundário |
| Final no MotherDuck (banco limpo) | **200,5 MiB** | ≈ 1,7× o Parquet |

- Nacional (contagem local): 74.791.846 estabelecimentos, **28.951.681 ativos** (38,7 %).
- **Projeção nacional (estimativa, não medição): ≈ 2,8 GiB** (3,6–4,2 GiB com margem). Recarga completa mensal tem pico ≈ 5,5 GiB por causa do failsafe de 7 dias — pode cruzar o limiar de atenção (7 GB).
- Consulta pelo app: ~150–180 ms por consulta (latência de rede domina), 8×5 concorrentes p95 ≈ 300 ms.
- `bench.py` (latência via token de leitura) e `bench_scenarios.py` (cenários A–G locais) reproduzem os números; `smoke-node.mts` testa o provedor do app contra o MotherDuck.

## Limiares e proteções

Limiares configuráveis (`MOTHERDUCK_STORAGE_ATTENTION_GB` 7 · `_ALERT_GB` 8 · `_CRITICAL_GB` 9). `upload.py` **bloqueia cargas** quando a última
medição passa do alerta (liberação consciente: `RF_ALLOW_OVER_LIMIT=1`). O app nunca carrega dados; o painel (`/dashboard/admin/receita-federal`) é só leitura.

## Limitações conhecidas

- A RF não publica checksums: integridade = tamanho + `zipfile.testzip`.
- Telefone/e-mail são **cadastrais, não verificados**; 77.846 ativos do PR não têm nenhum dos dois (mantidos).
- `md_information_schema` (uso/armazenamento) tem atraso de horas e não é visível ao token de leitura; usamos `pragma_database_size()` no pipeline.
- O servidor da RF derruba conexões longas: o download usa backoff (até 180 s) e retomada.
- **Plano gratuito do MotherDuck**: validar com o fornecedor se o uso comercial/entrega a terceiros é permitido e a transferência internacional (sem região no Brasil, LGPD) **antes de qualquer uso em produção**.
- Estratégia de atualização mensal (A: recarga completa × B: diferencial) ainda **não comparada com dados reais**: exige a competência anterior (~7 GB).

## Release para Cloudflare R2 (em avaliação; nada enviado ainda)

`python release.py --competencia 2026-12 --src pr_otimizado --out C:/dev/receita-federal-data/r2-sim` gera, localmente, o layout
`releases/AAAA-MM/{catalogo/uf=XX, indice_cnae_sec/uf=XX, referencias}` + `manifest.json` (tamanho e sha256 por arquivo) e `manifests/current.json`.
Paraná: 6 arquivos, 119,3 MB, 2.054.667 estabelecimentos.

`python bench_remote.py --root <pasta> --latency-ms 100` simula leitura remota (HTTP Range, latência fixa por requisição, DuckDB + httpfs).
Medido no Paraná, com 100 ms simulados por requisição (**não é R2 real**; não inclui TLS nem banda real):

| Consulta | Requisições (≈ operações Classe B) | Dados lidos | Latência típica |
|---|---|---|---|
| Cidade + CNAE (Pato Branco, 589 linhas) | 7–8 | 4,2 MB | 0,5–0,6 s |
| Contagem cidade + CNAE | 4 | 0,2 MB | 0,4 s |
| Cidade + CNAE + telefone + e-mail (Curitiba) | 17 | 13,4 MB | 0,7 s |
| Estado + CNAE (PR inteiro) | 42 | 35,8 MB | 1,3–1,4 s |
| CNAE secundário (índice) | 5–6 | 1,2 MB | 0,3–0,4 s |
| **Consulta por CNPJ** | 26–28 | **34–39 MB** | 0,7 s |

Conclusões: a ordenação (município, CNAE) funciona bem para as buscas por cidade; a **consulta por CNPJ varre quase o arquivo todo** (CNPJ não é a primeira chave de ordenação) e
precisa de um arquivo/partição própria por faixa de CNPJ (ou índice de CNPJ → localização) antes de ir à produção. ~8 operações Classe B por busca de cidade ⇒ a franquia de 10 milhões/mês
(a confirmar na Cloudflare) comportaria ordem de 1 milhão de buscas/mês, sem contar o cache.
