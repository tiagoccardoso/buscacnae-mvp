---
name: BuscaCNAE
description: Prospecção empresarial clara e previsível, com dados organizados para decisões comerciais.
colors:
  primary: "#0A5CE6"
  primary-hover: "#0850C9"
  primary-pressed: "#0746B0"
  primary-soft: "rgba(10, 92, 230, 0.10)"
  primary-contrast: "#FFFFFF"
  neutral-white: "#FFFFFF"
  neutral-canvas: "#F5F5F7"
  neutral-subtle: "#FBFBFD"
  neutral-elevated: "#FFFFFF"
  text-primary: "#1D1D1F"
  text-secondary: "#626267"
  text-tertiary: "#6E6E73"
  separator: "rgba(0, 0, 0, 0.10)"
  success: "#157A3A"
  warning: "#9A5B00"
  danger: "#C4210D"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Display, SF Pro Text, Segoe UI Variable Display, Segoe UI, Helvetica Neue, Roboto, system-ui, sans-serif"
    fontSize: "clamp(2.375rem, 3vw + 1.3rem, 4rem)"
    fontWeight: 600
    lineHeight: 1.06
    letterSpacing: "-0.028em"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Display, SF Pro Text, Segoe UI Variable Display, Segoe UI, Helvetica Neue, Roboto, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 600
    lineHeight: 1.2
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, SF Pro Display, Segoe UI Variable Text, Segoe UI, Helvetica Neue, Roboto, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, SF Pro Display, Segoe UI Variable Text, Segoe UI, Helvetica Neue, Roboto, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.45
rounded:
  xs: "6px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "22px"
  2xl: "28px"
  capsule: "999px"
spacing:
  space-1: "2px"
  space-2: "4px"
  space-3: "8px"
  space-4: "12px"
  space-5: "16px"
  space-6: "20px"
  space-7: "24px"
  space-8: "32px"
  space-9: "40px"
  space-10: "48px"
  space-12: "64px"
  space-14: "80px"
  space-16: "96px"
  space-20: "128px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-contrast}"
    typography: "{typography.label}"
    rounded: "{rounded.capsule}"
    padding: "0 16px"
    height: "36px"
  button-secondary:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.primary}"
    typography: "{typography.label}"
    rounded: "{rounded.capsule}"
    padding: "0 16px"
    height: "36px"
  input:
    backgroundColor: "{colors.neutral-elevated}"
    textColor: "{colors.text-primary}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "44px"
---

# Design System: BuscaCNAE

## Overview

**Creative North Star: “Prospecção clara e previsível”.**

O BuscaCNAE apresenta dados empresariais para apoiar decisões e rotinas de prospecção. A interface deve parecer profissional e precisa: conteúdo legível, nomes consistentes e estados que mostrem com clareza o que pode ser feito e o que aconteceu.

A linguagem visual combina o Azul BuscaCNAE com neutros claros, superfícies planas e contornos discretos. O tema escuro permanece disponível por preferência do sistema ou configuração explícita. Botões, campos, navegação e dados seguem a mesma hierarquia semântica em páginas públicas e autenticadas.

**Key Characteristics:**
- **Clareza operacional:** filtros, resultados e ações com hierarquia reconhecível.
- **Precisão:** textos objetivos, escala tipográfica legível e cor semântica consistente.
- **Discrição:** poucos efeitos decorativos; elevação leve reservada às superfícies que precisam se separar.

## Colors

A paleta combina azul saturado para ações e orientação com neutros frios para texto, fundos e separadores; cores semânticas comunicam estados.

### Primary
- **Azul BuscaCNAE** (`#0A5CE6`): ações principais, links e foco no tema claro. Hover `#0850C9`; pressionado `#0746B0`; fundo suave `rgba(10, 92, 230, 0.10)`.

### Neutral
- **Branco base** (`#FFFFFF`): fundo principal e superfícies elevadas no tema claro.
- **Cinza claro** (`#F5F5F7`): áreas agrupadas e fundos inset.
- **Branco sutil** (`#FBFBFD`): variação de fundo para separar áreas.
- **Texto principal** (`#1D1D1F`): conteúdo e títulos.
- **Texto secundário** (`#626267`): conteúdo auxiliar; contraste AA para texto pequeno sobre `#F5F5F7`.
- **Texto terciário** (`#6E6E73`): metadados e placeholders; contraste AA para texto pequeno sobre `#F5F5F7`.
- **Separador** (`rgba(0, 0, 0, 0.10)`): contornos e divisores discretos.

### Semantic
- **Sucesso** (`#157A3A`), **atenção** (`#9A5B00`) e **erro** (`#C4210D`) comunicam estados junto com texto ou ícones; cor não deve ser o único sinal.
- No tema escuro, o azul de ação é `#4C9BFF`, os fundos vão de `#000000` a `#1C1C1E`, o texto principal é `#F5F5F7` e separadores usam branco translúcido. Consulte `app/styles/tokens.css` para a paleta semântica completa.

## Typography

**Display Font:** pilha de sistema com SF Pro Display e Segoe UI Variable Display, com fallbacks de sistema.
**Body Font:** pilha de sistema com SF Pro Text e Segoe UI Variable Text, com fallbacks de sistema.
**Label/Mono Font:** rótulos usam a pilha de corpo; valores técnicos podem usar SF Mono, Cascadia Mono ou monospace.

**Character:** a tipografia é familiar e funcional. Títulos usam peso semibold e tracking mais fechado; texto de interface mantém escala legível e leading regular.

### Hierarchy
- **Display** (600, `clamp(2.375rem, 3vw + 1.3rem, 4rem)`, line-height 1.06): título principal de página.
- **Headline** (600, `1.0625rem`, line-height 1.2): títulos compactos e cabeçalhos de componente.
- **Title** (600, `1.375rem` a `clamp(1.625rem, 1vw + 1.2rem, 2.125rem)`): seções e grupos de conteúdo.
- **Body** (400, `1rem`, line-height 1.45): leitura e dados principais; medida geral de texto `62ch`.
- **Label** (600, `0.875rem`): rótulos e ações compactas.

## Layout

A grade de espaçamento parte de 4/8 px. O conteúdo padrão tem largura máxima de `1120px`, versões ampla de `1240px` e estreita de `720px`. Gutters variam de `16px` a `32px`; seções usam intervalos responsivos de `64px` a `112px`. Breakpoints documentados: `640px`, `820px`, `1080px` e `1280px`. O layout deve reordenar grupos e adaptar dados extensos para telas menores, em vez de apenas encolher os elementos.

## Elevation & Depth

O padrão é plano, com bordas suaves e camadas tonais. Cartões usam sombra de contato discreta; popovers e navegação flutuante podem usar material translúcido e sombra ambiente. Não aumentar sombras para criar hierarquia que já pode ser expressa por espaçamento, tipografia e superfícies. Em preferência por transparência reduzida, os elementos de vidro usam fundo opaco.

## Shapes

Campos têm cantos médios de `12px`; cartões, `16px`; tiles, `22px`; botões e chips usam formato cápsula. Contornos padrão têm `1px`; divisores usam a cor semântica `--separator`. O foco visível usa contorno de `2px`, offset de `2px`, e o azul de ação.

## Components

### Buttons
- **Caráter:** precisos e discretos; o preenchimento indica a ação de maior prioridade.
- **Primary:** fundo azul, texto de alto contraste, cápsula e altura mínima padrão de `36px`; tamanho grande usa `52px`.
- **Secondary:** fundo azul suave e texto azul; Ghost mantém o fundo transparente até a interação.
- **Hover / Focus:** mudança tonal rápida; foco visível com contorno de `2px` e offset de `2px`; estado pressionado reduz a escala para `0.97`.

### Cards / Containers
- **Tiles:** fundo neutro agrupado, sem borda ou sombra por padrão, raio de `22px`.
- **Cards:** superfície elevada branca, contorno de `1px`, raio de `16px`, padding de `20px` e sombra de contato leve.
- **Glass:** reservado ao cromo flutuante, com fallback opaco e suporte às preferências de transparência e contraste.

### Inputs / Fields
- **Style:** fundo elevado, contorno de `1px`, raio de `12px`, altura mínima de `44px` e padding horizontal de `16px`.
- **Focus:** contorno azul e halo translúcido de `4px`.
- **Error / Disabled:** borda semântica de erro; campos desabilitados recebem fundo inset e cursor não permitido.

### Navigation
- Cabeçalho público fixo ao topo com altura de `56px` e material translúcido. Links usam texto secundário, elevando contraste no hover e na página atual. Em largura menor que `820px`, a navegação desktop é substituída pelo menu mobile.

### Feedback
- Avisos e status usam texto e cor semântica, com preenchimentos suaves. Erros de formulário ficam próximos ao campo ou ação que falhou.

## Do's and Don'ts

### Do:
- **Do** use os tokens de `app/styles/tokens.css` em vez de repetir cores e medidas em componentes.
- **Do** use o Azul BuscaCNAE para ações principais e foco, preservando contraste de texto.
- **Do** mantenha bordas discretas e superfícies planas; use sombras leves para separação real.
- **Do** apresente rótulos e feedback em português claro e descreva estados sem depender apenas de cor.
- **Do** respeite tema escuro, foco de teclado e `prefers-reduced-motion`/`prefers-reduced-transparency`.

### Don't:
- **Don't** invente novas cores de marca, gradientes ou valores de sombra fora dos tokens sem justificar no sistema.
- **Don't** empilhe cartões quando espaçamento e hierarquia tipográfica forem suficientes.
- **Don't** use glass em superfícies de conteúdo comuns; reserve o material a navegação e elementos flutuantes.
- **Don't** transmita erro, sucesso ou seleção somente por cor.
