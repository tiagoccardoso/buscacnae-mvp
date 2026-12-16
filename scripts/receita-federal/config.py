"""Configuração do pipeline Receita Federal -> Parquet -> MotherDuck.

Nenhuma credencial é lida de arquivo: tokens vêm só de variáveis de ambiente.
"""
from __future__ import annotations

import os
from pathlib import Path

# Compartilhamento público oficial (Nextcloud/WebDAV) dos Dados Abertos do CNPJ.
# O "usuário" do WebDAV é o token público do compartilhamento (não é segredo).
RF_BASE_URL = "https://arquivos.receitafederal.gov.br"
RF_WEBDAV_ROOT = f"{RF_BASE_URL}/public.php/webdav"
RF_SHARE_TOKEN = os.environ.get("RF_SHARE_TOKEN", "YggdBLfdninEJX9")
RF_PORTAL_URL = "https://dados.gov.br/dados/conjuntos-dados/cadastro-nacional-da-pessoa-juridica---cnpj"

DATA_DIR = Path(os.environ.get("RF_DATA_DIR", "C:/dev/receita-federal-data"))
RAW_DIR = DATA_DIR / "raw"          # ZIPs baixados, por competência
EXTRACT_DIR = DATA_DIR / "extract"  # CSVs extraídos (temporários)
PARQUET_DIR = DATA_DIR / "parquet"  # saída Parquet, por competência
STATE_DB = DATA_DIR / "state.duckdb"  # manifesto local: downloads, importações

# Grupos de arquivos oficiais. Sócios/Qualificações ficam fora (fase 2: sem dados societários).
REFERENCE_FILES = ["Cnaes", "Motivos", "Municipios", "Naturezas", "Paises", "Simples"]
PARTITIONED_FILES = {"Empresas": 10, "Estabelecimentos": 10}
EXCLUDED_FILES = ["Socios", "Qualificacoes"]

HTTP_TIMEOUT = 60
DOWNLOAD_RETRIES = 8
BACKOFF_MAX = 180  # s; o servidor da RF derruba conexões sob carga
PAUSE_BETWEEN_FILES = 5  # s
CHUNK = 1024 * 1024

MOTHERDUCK_DATABASE = os.environ.get("MOTHERDUCK_DATABASE", "buscacnae_dev")
# Token de escrita só no pipeline de importação; o app usa MOTHERDUCK_RO_TOKEN.
MOTHERDUCK_WRITE_TOKEN_ENV = "MOTHERDUCK_TOKEN"

# Escopo do piloto (UF e municípios de teste).
PILOT_UF = "PR"
PILOT_MUNICIPIOS = ["PATO BRANCO", "CURITIBA", "CASCAVEL", "LONDRINA", "MARINGA", "FRANCISCO BELTRAO"]
