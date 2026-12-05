# Auditoria de UX/UI — BuscaCNAE — 05/12/2026

## Resumo e escopo

Revisão solicitada na branch `codex/buscacnae-visual-audit`, com leitura do README e do Design System, inspeção estática do formulário de busca pública e da precificação, crítica independente das páginas públicas e varredura do detector Impeccable.

Foram observadas em leitura as rotas públicas `/`, `/pricing`, `/faq` e `/sign-in`. A crítica de UX deu **29/40** nas heurísticas de Nielsen. O detector analisou arquivos de interface em `app/` e `components/` e retornou `[]`. Não houve interação com formulários da produção.

O contexto visual foi registrado em `DESIGN.md` e `.impeccable/design.json` com as escolhas do usuário: “Prospecção clara e previsível”, tom profissional e preciso, Azul BuscaCNAE com neutros claros, planos leves e componentes precisos e discretos. O CLI instalado não oferece os comandos `impeccable init` nem `impeccable document`; a documentação foi montada manualmente a partir da referência `reference/document.md` da skill, após extração dos tokens existentes.

As telas autenticadas não foram avaliadas em execução: não foi fornecida conta de teste, o repositório não tem suíte/configuração E2E Playwright e o navegador isolado não conseguiu conectar a `127.0.0.1:3000`. A tentativa de screenshot do Impeccable também parou por ausência de Chrome/Chromium. Portanto, não há comparação de screenshots antes/depois.

## Achados e correções

| Prioridade | Achado confirmado | Correção |
|---|---|---|
| P1 | Quando a busca pública falhava, a volta para `/?error=...` descartava as seleções feitas e reiniciava o formulário. | A busca passou a usar `useActionState`; erros retornam no próprio formulário e os valores controlados permanecem selecionados. O alerta anterior some durante uma nova tentativa. |
| P2 | O seletor de CNAE solicitava até 30 itens sem texto e 40 depois de digitar. | A lista inicial foi reduzida a 8 itens; a busca digitada preserva o limite de 40. |
| P2 | As faixas de preço usavam descrições vagas (“informações adicionais”, “mais sinais”). | Os textos agora explicam se telefone e/ou e-mail foram identificados. Valores e classificação não mudaram. |
| P2 | O token claro `--label-tertiary` tinha contraste de 3,33:1 em fundo `#F5F5F7`, abaixo dos 4,5:1 para texto pequeno. | `--label-secondary` mudou para `#626267` e `--label-tertiary` para `#6E6E73`: 5,57:1 e 4,66:1, respectivamente, sobre `#F5F5F7`. Tokens de tema escuro não mudaram. |

## Notas de 0 a 10

Notas estimadas para o escopo público revisado, não uma certificação do produto inteiro. Os valores pós são uma avaliação de código e copy; não foram confirmados por renderização pós-alteração.

| Dimensão | Antes | Depois (estimado) | Evidência e limite |
|---|---:|---:|---|
| Design visual | 6,5 | 6,8 | Hierarquia existente preservada; contraste do texto auxiliar corrigido. Sem screenshot pós. |
| Consistência | 8,0 | 8,2 | Tokens semânticos mantidos e documentação atualizada. |
| Usabilidade | 6,0 | 7,5 | Recuperação de erros preserva a busca; sugestões iniciais mais curtas. Fluxo não executado no navegador. |
| Responsividade | 6,5 | 6,5 | O CSS responsivo existente foi preservado; resoluções não puderam ser verificadas localmente. |
| Acessibilidade | 5,5 | 6,5 | Contraste do texto auxiliar atingiu AA em fundos neutros documentados; teclado/leitor de tela não foram verificados em runtime. |
| Desempenho | 6,5 | 6,7 | O payload inicial de sugestões caiu de 30 para 8 opções; sem medição de rede ou Core Web Vitals. |
| Experiência comercial | 6,0 | 7,5 | Diferenças entre faixas agora são concretas; checkout não foi testado. |
| Maturidade do Design System | 8,0 | 8,2 | Tokens e padrões atualizados em `DESIGN-SYSTEM.md`; sem revisão integral de todos os componentes. |

## Validação

- `npm run lint`: passou, 0 erros e 39 avisos. O lint direcionado aos arquivos alterados passou; os avisos observados são de efeitos/hooks existentes em `search-filter-builder.tsx`.
- TypeScript direcionado aos módulos alterados: passou.
- `npm run typecheck`: falhou com declarações ausentes para `echarts/core`, `echarts/charts`, `echarts/components` e `echarts/renderers`; também surgem parâmetros implicitamente `any` nos módulos de inteligência.
- `npm run build`: compilação JavaScript concluída; etapa de TypeScript falhou pelo mesmo problema de declarações do ECharts.
- `npm test`: 301 de 302 passaram. `expiração periódica remove o que venceu desde a última gravação` falhou uma vez na execução completa (`deleted=0`, esperado 2) e passou ao ser executado isoladamente. A falha agregada não foi corrigida nesta revisão de interface.
- `impeccable detect --json app` e `... components`: `[]`.
- `impeccable init` e `impeccable document` não constam nos comandos suportados pela versão instalada; `DESIGN.md` e `.impeccable/design.json` foram elaborados manualmente conforme a referência fornecida pela skill.
- `git diff --check`: sem problemas de whitespace.
- E2E, inspeção visual pós, screenshots e Core Web Vitals: não executados por falta de acesso local do navegador e de configuração E2E no repositório.

## Pendências

- Validar as páginas internas em uma conta/ambiente de teste e adicionar uma suíte E2E mínima.
- Capturar screenshots antes/depois em viewports de referência quando o servidor local puder ser aberto no navegador.
- Corrigir ou explicar a falha agregada intermitente no teste de expiração do índice.
- Corrigir os tipos dos submódulos ECharts para liberar `typecheck` e `build` completos.
- `graphify-out/` não existe no repositório; não havia mapa do Graphify para atualizar.
- O contexto do produto já está descrito no README e nas notas existentes; a skill não disponibiliza o comando `init` para gerar `PRODUCT.md`.

Nenhum valor de preço, regra de classificação de leads, Stripe, autenticação, banco de dados ou integração comercial foi alterado.
