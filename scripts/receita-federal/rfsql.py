"""Leitura dos CSVs oficiais e SQL de transformação compartilhados por transform.py e bench_scenarios.py."""
from __future__ import annotations

import json
from pathlib import Path

import duckdb

import config

REPO_ROOT = Path(__file__).resolve().parents[2]
GEO_JSON = REPO_ROOT / "data" / "municipios-geo.json"

EST_COLS = ["cnpj_basico", "cnpj_ordem", "cnpj_dv", "matriz_filial", "nome_fantasia", "situacao_cadastral",
            "data_situacao", "motivo_situacao", "cidade_exterior", "pais", "data_inicio_atividade", "cnae_principal",
            "cnaes_secundarios", "tipo_logradouro", "logradouro", "numero", "complemento", "bairro", "cep", "uf",
            "municipio_rf", "ddd1", "telefone1", "ddd2", "telefone2", "ddd_fax", "fax", "email", "situacao_especial",
            "data_situacao_especial"]
EMP_COLS = ["cnpj_basico", "razao_social", "natureza_juridica", "qualificacao_responsavel", "capital_social", "porte", "ente_federativo"]
SIMPLES_COLS = ["cnpj_basico", "opcao_simples", "data_opcao_simples", "data_exclusao_simples", "opcao_mei", "data_opcao_mei", "data_exclusao_mei"]
CODE_DESC = ["codigo", "descricao"]
PORTES = {0: "NAO INFORMADO", 1: "MICRO EMPRESA", 3: "EMPRESA DE PEQUENO PORTE", 5: "DEMAIS"}


def csv_expr(files: list[Path], cols: list[str]) -> str:
    cdef = ", ".join(f"'{c}': 'VARCHAR'" for c in cols)
    paths = ", ".join("'" + p.as_posix().replace("'", "''") + "'" for p in files)
    return (f"read_csv([{paths}], delim=';', header=false, quote='\"', escape='\"', encoding='utf-8', "
            f"columns={{{cdef}}}, all_varchar=true, parallel=true)")


def find_csvs(comp: str, prefix: str) -> list[Path]:
    root = config.EXTRACT_DIR / comp
    files = sorted(p for d in root.glob(f"{prefix}*") if d.is_dir() for p in d.iterdir() if not p.name.endswith((".part", ".done")))
    if not files:
        raise FileNotFoundError(f"CSV não encontrado para {prefix} em {root} (rode extract.py)")
    return files


def new_connection(path: str = ":memory:", memory_limit: str | None = None) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect(path)
    con.execute("PRAGMA threads=4")
    if memory_limit:
        con.execute(f"PRAGMA memory_limit='{memory_limit}'")
    (config.DATA_DIR / "tmp").mkdir(parents=True, exist_ok=True)
    con.execute(f"PRAGMA temp_directory='{(config.DATA_DIR / 'tmp').as_posix()}'")
    return con


def load_ibge(con) -> None:
    geo = json.loads(GEO_JSON.read_text(encoding="utf-8"))
    idx = {f: i for i, f in enumerate(geo["fields"])}
    rows = [(int(c[idx["ibge"]]), c[idx["nome"]], c[idx["uf"]]) for c in geo["cities"]]
    con.execute("CREATE OR REPLACE TABLE ibge_raw(ibge INTEGER, nome VARCHAR, uf VARCHAR)")
    con.executemany("INSERT INTO ibge_raw VALUES (?,?,?)", rows)
    con.execute("CREATE OR REPLACE TABLE ibge AS SELECT ibge, nome, uf, upper(strip_accents(nome)) AS chave FROM ibge_raw")


def load_reference(con, comp: str) -> None:
    for tbl, prefix in [("ref_cnaes", "Cnaes"), ("ref_motivos", "Motivos"), ("ref_municipios_rf", "Municipios"),
                        ("ref_naturezas", "Naturezas"), ("ref_paises", "Paises")]:
        con.execute(f"CREATE OR REPLACE TABLE {tbl} AS SELECT trim(codigo) AS codigo, trim(descricao) AS descricao FROM {csv_expr(find_csvs(comp, prefix), CODE_DESC)}")


def create_est_raw(con, comp: str, where: str) -> None:
    """est_raw: as 30 colunas oficiais (VARCHAR) das linhas que satisfazem `where` (alias e)."""
    con.execute(f"CREATE OR REPLACE TABLE est_raw AS SELECT e.* FROM {csv_expr(find_csvs(comp, 'Estabelecimentos'), EST_COLS)} e WHERE {where}")


def create_emp_sim_raw(con, comp: str, restrict: bool = True) -> None:
    flt = "WHERE upper(cnpj_basico) IN (SELECT DISTINCT upper(cnpj_basico) FROM est_raw)" if restrict else ""
    con.execute(f"CREATE OR REPLACE TABLE emp_raw AS SELECT * FROM {csv_expr(find_csvs(comp, 'Empresas'), EMP_COLS)} {flt}")
    con.execute(f"CREATE OR REPLACE TABLE sim_raw AS SELECT * FROM {csv_expr(find_csvs(comp, 'Simples'), SIMPLES_COLS)} {flt}")


DATE = lambda c: f"try_strptime(nullif(nullif({c},'0'),'00000000'), '%Y%m%d')::DATE"

# Tabela larga tipada (1 linha = 1 estabelecimento). Desconhecido => NULL (nunca FALSE/0/'').
WIDE_SELECT = f"""
SELECT upper(e.cnpj_basico||e.cnpj_ordem||e.cnpj_dv) AS cnpj,
  (e.matriz_filial = '1') AS matriz,
  nullif(trim(e.nome_fantasia),'') AS fantasia,
  nullif(trim(p.razao_social),'') AS razao_social,
  e.uf AS uf,
  i.ibge AS mun_ibge,
  try_cast(e.municipio_rf AS USMALLINT) AS mun_rf,
  try_cast(e.cnae_principal AS INTEGER) AS cnae,
  nullif(list_filter(list_transform(string_split(coalesce(e.cnaes_secundarios,''), ','), lambda x: try_cast(trim(x) AS INTEGER)), lambda x: x IS NOT NULL), []) AS cnaes_sec,
  {DATE('e.data_inicio_atividade')} AS abertura,
  nullif(regexp_replace(e.cep,'\\D','','g'),'') AS cep,
  nullif(trim(e.tipo_logradouro),'') AS tipo_logradouro, nullif(trim(e.logradouro),'') AS logradouro,
  nullif(trim(e.numero),'') AS numero, nullif(trim(e.complemento),'') AS complemento, nullif(trim(e.bairro),'') AS bairro,
  CASE WHEN regexp_matches(e.ddd1||e.telefone1,'^[1-9][0-9][2-9][0-9]{{7,8}}$') THEN e.ddd1||e.telefone1 END AS tel1,
  CASE WHEN regexp_matches(e.ddd2||e.telefone2,'^[1-9][0-9][2-9][0-9]{{7,8}}$') THEN e.ddd2||e.telefone2 END AS tel2,
  CASE WHEN regexp_matches(lower(trim(e.email)),'^[a-z0-9._%+\\-]+@[a-z0-9.\\-]+\\.[a-z]{{2,}}$') THEN lower(trim(e.email)) END AS email,
  try_cast(replace(replace(p.capital_social,'.',''),',','.') AS DECIMAL(18,2)) AS capital,
  try_cast(p.porte AS UTINYINT) AS porte,
  try_cast(p.natureza_juridica AS USMALLINT) AS natureza,
  CASE s.opcao_simples WHEN 'S' THEN true WHEN 'N' THEN false END AS simples,
  CASE s.opcao_mei WHEN 'S' THEN true WHEN 'N' THEN false END AS mei
FROM est_raw e
LEFT JOIN emp_raw p ON upper(p.cnpj_basico) = upper(e.cnpj_basico)
LEFT JOIN sim_raw s ON upper(s.cnpj_basico) = upper(e.cnpj_basico)
LEFT JOIN ref_municipios_rf m ON m.codigo = e.municipio_rf
LEFT JOIN ibge i ON i.chave = upper(strip_accents(m.descricao)) AND i.uf = e.uf
"""
