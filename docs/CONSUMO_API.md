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

## Regras de cobrança informadas pelo operador (2026-12-16)

Fonte: informado pelo dono do produto; **não documentado publicamente** pelo fornecedor.

- Pesquisa avançada (v5): cobrada **por registro retornado** (pesquisa vazia = 0).
- Consulta por CNPJ: custa **1 registro**.
- Chamada vazia ou com erro: **não consome** crédito.
- Não confirmado: se `limite: 1` devolve `total` e custa 1 crédito (teste real de até 10 créditos pendente).

Consequências já aplicadas:
- O registro de consumo grava `quantity = registros retornados` (`unit: row`) nas pesquisas; erros gravam 0.
- Créditos estimados = registros × regra + detalhes × regra (painel Administração → Consumo).
- Reprecificação da linha de base: uma pesquisa pré-pagamento de 1.000 empresas custa cerca de **2.000 créditos** (1.000 registros + 1.000 detalhamentos), não 1.020 requisições.

## Validade da ficha da empresa

`cache.company_ttl_days` (padrão 30) agora é usada: a ficha não reconsulta o fornecedor enquanto o carimbo
`casadosdados_detalhe_em` estiver dentro da validade, mesmo com poucos campos preenchidos (antes, empresas sem
e-mail/telefone/CEP reconsultavam a cada abertura, 1 crédito por abertura).
`cache.count_ttl_hours` ainda **não** é usada: será usada na contagem da Fase B.

## Fase B — compra com cotação e aquisição só após o pagamento

Estado: **núcleo + webhook + retomada implementados, atrás da flag `ACQUISITION_FLOW_ENABLED` (desligada)**. Telas/rotas do
cliente (cotação, escolha de categoria, checkout, acompanhamento) e a ligação da entrega com as listas/downloads atuais **ainda
não existem**; o fluxo atual de venda segue intacto. Esquema: `sql/neon_acquisition_orders.sql` (aplicado só na homologação).

Fluxo: Filtros → Cotação (4 contagens de 1 registro, cumulativas: `phone ⊆ base`, `email ⊆ base`, `complete ⊆ phone ∩ email`)
→ Pedido (categoria + quantidade ≤ contada) → Checkout (uma sessão por pedido, idempotente) → Pagamento confirmado (webhook:
evento + pedido numa única instrução; valor/moeda conferidos) → Aquisição retomável (cursor por deslocamento com CAS, trava por
pedido que **falha fechada**, lotes de até 5 páginas) → Entrega. Reembolso proporcional automático se entregar menos
(`floor(pago × não entregues ÷ contratados)`, intenção registrada antes de chamar o Stripe, chave de idempotência com o total).
Divergência de pagamento (valor/moeda/pedido inexistente) = nada adquirido + reembolso integral. Orçamento: contador atômico
por ciclo (mês calendário, UTC). O teto vem da configuração `budget.cycle_credit_limit` (Administração → Configurações); com 0 vale o total de créditos do plano cadastrado; `ACQUISITION_CREDIT_LIMIT` é só o padrão inicial e o valor salvo no painel tem precedência. Falha de leitura das configurações mantém o último valor bom. Falta de orçamento = pedido `failed` e reembolso integral.

Retomada: `GET /api/acquisition/resume` (cron; `Authorization: Bearer $CRON_SECRET`) continua pedidos `paid/processing` parados,
conclui reembolsos pendentes e pedidos terminais sem reembolso. **Falta registrar o cron na Vercel** (plano ainda não verificado;
no plano Hobby o cron é diário).

Riscos residuais conhecidos:
- Se o processo cair depois de o fornecedor responder uma página e antes de gravar o cursor, a retomada repete essa página
  (custo máximo: uma página). Sem idempotência do fornecedor não há correção local.
- Se a ordenação do fornecedor não for estável entre páginas, pode haver registros repetidos (descartados e pagos) ou pulados.
- A reserva de créditos usa `INSERT … ON CONFLICT DO UPDATE … WHERE` (correto em Postgres real); os testes rodam em PGlite
  (conexão única) e **não provam concorrência real**.
- Custo da contagem (`limite: 1`) **não confirmado** com créditos reais (teste adiado); cotações saem com `counts_confirmed=false`.
- Cada cotação nova gasta até 4 créditos (limite de 30/hora por cliente e uma consulta por filtro por vez).


## Fase C — painel e configurações

- `/admin/configuracoes`: TTLs de cache, limites de orçamentos por cliente (hora/dia), teto de créditos e margem mínima; cada alteração é validada e auditada (valor anterior e novo) na mesma transação.
- `/admin/eficiencia`: créditos por origem/motivo e por dia, cache, funil orçamento → pedido → entrega, reembolsos e margem estimada por empresa (inclui os créditos gastos nas contagens dos orçamentos). Pedidos pagos, receita, entregas e créditos usam a mesma janela (`paid_at`).
- Alertas calculados ao abrir a tela (créditos 50/70/85/95/100%, projeção após 3 dias de ciclo, margem, reembolsos, erros, pedidos parados). Não há envio por e-mail.
