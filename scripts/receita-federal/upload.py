"""Carrega os Parquet de uma competência no MotherDuck e (opcionalmente) publica.

Modelo de publicação controlada:
  - Dados vão para o schema `rf_AAAA_MM` (tabelas rf_*). Nada em `main` muda durante a carga.
  - `--publish` recria as VIEWS `main.rf_*` apontando para o schema da competência (troca atômica por transação).
  - Rollback: `--publish --competencia <anterior>` reaponta as views. Dados antigos permanecem até limpeza manual.
  - Controle: tabelas `main.rf_competencias` e `main.rf_importacoes` (histórico, métricas, status).
Credencial: variável MOTHERDUCK_TOKEN (escrita) lida do ambiente; nunca impressa nem gravada.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import uuid
from pathlib import Path

import duckdb

import config
from download import log

DATA_TABLES = ["rf_cnaes", "rf_municipios", "rf_naturezas", "rf_portes", "rf_estabelecimentos", "rf_cnaes_secundarios"]
OPTIONAL_TABLES = ["rf_situacao_referenciados"]
VIEWS = ["rf_catalogo_pesquisa"] + DATA_TABLES + OPTIONAL_TABLES  # views antigas a remover antes da troca

CATALOG_VIEW = """
CREATE OR REPLACE VIEW main.rf_catalogo_pesquisa AS
SELECT e.cnpj, left(e.cnpj, 8) AS cnpj_basico, e.matriz AS is_matriz, e.uf, e.mun_ibge AS municipio_ibge, m.nome AS municipio_nome,
       lpad(e.cnae::VARCHAR, 7, '0') AS cnae_principal, e.cnaes_sec, e.razao_social, e.fantasia AS nome_fantasia,
       e.abertura AS data_inicio_atividade, year(e.abertura) AS ano_abertura, e.porte, e.natureza, e.capital AS capital_social,
       e.simples AS optante_simples, e.mei AS optante_mei, (e.tel1 IS NOT NULL OR e.tel2 IS NOT NULL) AS tem_telefone,
       (e.email IS NOT NULL) AS tem_email, e.tel1, e.tel2, e.email, e.cep, e.tipo_logradouro, e.logradouro, e.numero,
       e.complemento, e.bairro, '02' AS situacao_cadastral, 'ATIVA' AS situacao_descricao
FROM {schema}.rf_estabelecimentos e LEFT JOIN {schema}.rf_municipios m ON m.ibge = e.mun_ibge
"""


def schema_for(comp: str) -> str:
    if not re.fullmatch(r"\d{4}-\d{2}", comp):
        raise ValueError("competência inválida")
    return "rf_" + comp.replace("-", "_")


def connect() -> duckdb.DuckDBPyConnection:
    if not os.environ.get(config.MOTHERDUCK_WRITE_TOKEN_ENV):
        raise SystemExit(f"{config.MOTHERDUCK_WRITE_TOKEN_ENV} não definido no ambiente")
    return duckdb.connect(f"md:{config.MOTHERDUCK_DATABASE}")


def ensure_control_tables(con) -> None:
    con.execute("""CREATE TABLE IF NOT EXISTS main.rf_competencias (competencia VARCHAR PRIMARY KEY, schema_name VARCHAR, escopo VARCHAR,
                   estabelecimentos BIGINT, publicada BOOLEAN, atualizada_em TIMESTAMP)""")
    con.execute("""CREATE TABLE IF NOT EXISTS main.rf_importacoes (id VARCHAR PRIMARY KEY, competencia VARCHAR, escopo VARCHAR, status VARCHAR,
                   iniciada_em TIMESTAMP, finalizada_em TIMESTAMP, segundos DOUBLE, linhas_por_tabela JSON, parquet_bytes BIGINT, erro VARCHAR)""")
    # importações que ficaram "em_andamento" (processo interrompido) são marcadas, nunca apagadas
    con.execute("UPDATE main.rf_importacoes SET status='interrompida', finalizada_em=now(), erro='processo encerrado antes de concluir' WHERE status='em_andamento' AND iniciada_em < now() - INTERVAL 30 MINUTE")


def load(con, comp: str, pq_dir: Path, escopo: str, fresh: bool = False) -> dict:
    schema = schema_for(comp)
    imp_id, t0 = str(uuid.uuid4()), time.time()
    con.execute("INSERT INTO main.rf_importacoes (id, competencia, escopo, status, iniciada_em) VALUES (?,?,?,?, now())", [imp_id, comp, escopo, "em_andamento"])
    try:
        if fresh:  # recarga limpa: remove views que apontam para o schema e o próprio schema (só dados de carga anterior)
            for v in VIEWS:
                con.execute(f"DROP VIEW IF EXISTS main.{v}")
            con.execute(f"DROP SCHEMA IF EXISTS {schema} CASCADE")
        con.execute(f"CREATE SCHEMA IF NOT EXISTS {schema}")
        counts = {}
        for t in DATA_TABLES + [x for x in OPTIONAL_TABLES if (pq_dir / f"{x}.parquet").exists()]:
            src = (pq_dir / f"{t}.parquet").as_posix()
            con.execute(f"CREATE OR REPLACE TABLE {schema}.{t} AS SELECT * FROM read_parquet('{src}')")
            counts[t] = con.execute(f"SELECT count(*) FROM {schema}.{t}").fetchone()[0]
            log("table_loaded", table=t, rows=counts[t])
        size = sum(p.stat().st_size for p in pq_dir.glob("*.parquet"))
        con.execute("""INSERT OR REPLACE INTO main.rf_competencias VALUES (?,?,?,?, coalesce((SELECT publicada FROM main.rf_competencias WHERE competencia=?), false), now())""",
                    [comp, schema, escopo, counts["rf_estabelecimentos"], comp])
        con.execute("UPDATE main.rf_importacoes SET status='concluida', finalizada_em=now(), segundos=?, linhas_por_tabela=?, parquet_bytes=? WHERE id=?",
                    [round(time.time() - t0, 1), json.dumps(counts), size, imp_id])
        return counts
    except Exception as e:
        con.execute("UPDATE main.rf_importacoes SET status='falhou', finalizada_em=now(), erro=? WHERE id=?", [str(e)[:500], imp_id])
        raise


_UNITS = {"bytes": 1, "byte": 1, "kib": 1024, "mib": 1024**2, "gib": 1024**3, "tib": 1024**4}


def _parse_size(text) -> int | None:
    """'380.7 MiB' -> bytes. Devolve None se não reconhecer (nunca inventa valor)."""
    m = re.fullmatch(r"\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)\s*", str(text or ""))
    if not m or m.group(2).lower() not in _UNITS:
        return None
    return int(float(m.group(1)) * _UNITS[m.group(2).lower()])


def record_storage(con, comp: str) -> None:
    """Grava uma medição REAL do banco (blocos em uso) para o painel admin, que só tem token de leitura.
    Não inclui retenção/failsafe do MotherDuck (cobrada à parte)."""
    con.execute("""CREATE TABLE IF NOT EXISTS main.rf_metricas_armazenamento (medido_em TIMESTAMP, competencia VARCHAR,
                   bytes_usados BIGINT, estabelecimentos BIGINT)""")
    row = con.execute("SELECT database_size FROM pragma_database_size() WHERE database_name = ?", [config.MOTHERDUCK_DATABASE]).fetchone()
    size = _parse_size(row[0]) if row else None
    if size is None:
        log("storage_not_recorded", reason="pragma_database_size sem tamanho legível para o banco")
        return
    row = (size,)
    estab = con.execute("SELECT estabelecimentos FROM main.rf_competencias WHERE competencia = ?", [comp]).fetchone()
    con.execute("INSERT INTO main.rf_metricas_armazenamento VALUES (now(), ?, ?, ?)", [comp, int(row[0]), estab[0] if estab else None])
    log("storage_recorded", bytes=int(row[0]))


def publish(con, comp: str) -> None:
    schema = schema_for(comp)
    if con.execute("SELECT count(*) FROM main.rf_competencias WHERE competencia=?", [comp]).fetchone()[0] == 0:
        raise SystemExit(f"competência {comp} não foi carregada")
    con.execute("BEGIN")
    try:
        for t in DATA_TABLES + [x for x in OPTIONAL_TABLES if con.execute("SELECT count(*) FROM duckdb_tables() WHERE schema_name=? AND table_name=?", [schema, x]).fetchone()[0]]:
            con.execute(f"CREATE OR REPLACE VIEW main.{t} AS SELECT * FROM {schema}.{t}")
        con.execute(CATALOG_VIEW.format(schema=schema))
        con.execute("UPDATE main.rf_competencias SET publicada = (competencia = ?)", [comp])
        con.execute("COMMIT")
    except Exception:
        con.execute("ROLLBACK"); raise
    log("published", competencia=comp, schema=schema)


def guard_storage(con) -> None:
    """Bloqueia cargas volumosas quando a última medição já passou do limiar de ALERTA (padrão 8 GB)."""
    alert_gb = float(os.environ.get("MOTHERDUCK_STORAGE_ALERT_GB", "8"))
    try:
        row = con.execute("SELECT bytes_usados FROM main.rf_metricas_armazenamento ORDER BY medido_em DESC LIMIT 1").fetchone()
    except duckdb.Error:
        return  # ainda sem medição registrada
    if row and row[0] and row[0] / 1024**3 > alert_gb and os.environ.get("RF_ALLOW_OVER_LIMIT") != "1":
        raise SystemExit(f"armazenamento em {row[0] / 1024**3:.2f} GB (> {alert_gb} GB): carga bloqueada. "
                         "Libere espaço ou defina RF_ALLOW_OVER_LIMIT=1 conscientemente.")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--competencia", required=True)
    ap.add_argument("--out", help="subpasta de parquet (ex.: pilot_pato_branco). Omitir com --publish-only")
    ap.add_argument("--escopo", default="piloto")
    ap.add_argument("--fresh", action="store_true", help="recria o schema da competência (apaga carga anterior da MESMA competência)")
    ap.add_argument("--publish", action="store_true", help="publicar após carregar")
    ap.add_argument("--publish-only", action="store_true", help="só repontar views (rollback/ativação)")
    a = ap.parse_args()
    con = connect()
    ensure_control_tables(con)
    if not a.publish_only:
        if not a.out:
            raise SystemExit("--out é obrigatório para carregar")
        guard_storage(con)
        load(con, a.competencia, config.PARQUET_DIR / a.competencia / a.out, a.escopo, a.fresh)
    if a.publish or a.publish_only:
        publish(con, a.competencia)
    if not a.publish_only:
        record_storage(con, a.competencia)
    return 0


if __name__ == "__main__":
    sys.exit(main())
