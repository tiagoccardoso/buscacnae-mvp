# Consumo da API de dados empresariais — otimização (fase A)

Branch `feat/api-consumption-optimization` (empilhada sobre `feat/platform-admin-cost-optimization`).
Princípio: cada requisição ao fornecedor deve ter finalidade operacional ou comercial justificável.

## Regras de cobrança — o que está CONFIRMADO e o que NÃO está

| Item | Situação |
|---|---|
| Pesquisa avançada e consulta por CNPJ exigem saldo > 0 | Confirmado (documentação pública) |
| Crédito por requisição × por registro × por detalhamento | **Não confirmado** (não consta na documentação pública; portal exige login) |
| Pesquisa vazia / requisição com erro / retry são cobrados? | **Não confirmado** |
| Endpoint de saldo, consumo ou histórico | **Não consta** (consumo é registrado localmente; conciliação manual) |
| Limites de requisições (rate limit) | **Não consta** |
| Regras de cache, armazenamento e revenda | **Não consta** — validar no contrato antes de ampliar retenção |
| Contagem sem retornar registros | API v5 devolve `total`; custo de uma página mínima **não confirmado** |
| Filtros `com_email` / `com_telefone` na v5 | Presentes no código (permitem contagem por categoria) |

## Fluxo atual (linha de base)

`prepareSearchOrder` (busca, mapa "Buscar nesta área") executa, **antes do pagamento**, para cada combinação CNAE × local:
pesquisa paginada (até 1.000 resultados) + `GET /v4/cnpj` de cada empresa. O preço por categoria
(Base R$0,05 · Contato R$0,10 · Contato plus R$0,15 · Completo R$0,20) depende de telefone/e-mail obtidos nesse detalhamento.

### Linha de base SIMULADA (mocks, sem crédito real; `tests/baseline-consumo-simulado.test.mts`)

| Cenário | Requisições ao fornecedor |
|---|---|
| Pesquisa, 100 empresas disponíveis | 102 (2 pesquisas + 100 detalhes) |
| Pesquisa, 1.000 disponíveis | 1.020 (20 + 1.000) |
| Pesquisa, 5.000 disponíveis (teto 1.000) | 1.020 (20 + 1.000) |
| Fornecedor em 503 — antes da fase A | 3 por tentativa |
| Fornecedor em 503 — depois da fase A | 1 por tentativa |

Esses números contam requisições, **não créditos nem reais**. Não há histórico real: a tabela de consumo só existe na homologação.

## Fase A — implementado (sem mudança comercial)

- **Retries:** 429 com `Retry-After` curto → 1 nova tentativa. Timeout, rede e 5xx **não** são repetidos (a requisição pode ter sido cobrada).
- **Circuit breaker** por instância: 5 falhas de infraestrutura em 60 s abrem o circuito por 30 s (nenhuma requisição enviada).
- **Deduplicação entre instâncias:** trava no Neon (`provider_request_leases`, TTL 120 s) por pesquisa equivalente; instâncias concorrentes aguardam (até 30 s) o resultado em `provider_cache`. Sem banco/tabela → comportamento anterior.
- **Configurações administráveis** (`platform_settings`, validadas): validade do cache de pesquisas (padrão 24 h = comportamento anterior), de contagens (24 h) e de fichas (30 dias). Interface na fase C.
- **Registro de consumo:** motivo (`reason`) e funcionalidade por chamada (busca, mapa, ficha); pausa automática quando a tabela não existe; agregação diária (`provider_usage_daily`) e retenção de 45 dias dos eventos brutos (`scripts/admin/usage-rollup.mjs`).

## Pendente

- **Fase B (crítica, aguarda respostas do usuário):** contagem por categoria → orçamento → checkout → aquisição após pagamento, estados do pedido, reserva de orçamento, política de complemento/reembolso, amostra antes da compra.
- **Fase C:** painel "Eficiência da API", limites de pesquisas gratuitas, alertas por e-mail, edição das configurações.
- Webhook do Stripe: hoje valida assinatura mas não registra `event.id` (idempotência explícita entra na fase B).
