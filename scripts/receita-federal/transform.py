"""Transforma os CSVs oficiais (UTF-8 após extract.py) em Parquet OTIMIZADO, só estabelecimentos ATIVOS.

Estrutura final (escolhida por benchmark local, ver docs/RECEITA_FEDERAL_PIPELINE.md):
  rf_estabelecimentos     1 linha por estabelecimento ativo (situação '02'), tabela larga tipada, ordenada por (uf, mun_ibge, cnae, cnpj)
  rf_cnaes_secundarios    índice de busca (cnae, uf, cnpj) ordenado por cnae — 3x mais rápido que list_contains
  rf_cnaes / rf_municipios / rf_naturezas / rf_portes   dimensões pequenas (descrições não se repetem por linha)
  rf_situacao_referenciados   (opcional) situação de CNPJs informados em --lookup-cnpjs, mesmo se NÃO ativos
Regras: desconhecido => NULL; CNPJ VARCHAR (alfanumérico seguro); ZSTD nível 9; sem JSON, sem fax, sem sócios.
Filtro de ativos é aplicado ANTES de qualquer envio ao MotherDuck.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import config
import rfsql
from download import log

ACTIVE = "02"  # Receita Federal: 01 nula, 02 ativa, 03 suspensa, 04 inapta, 08 baixada


def run(comp: str, ufs: list[str] | None, out_dir: Path, lookup_file: Path | None, memory_limit: str | None) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    con = rfsql.new_connection(memory_limit=memory_limit)
    t0 = time.time()
    rfsql.load_ibge(con); rfsql.load_reference(con, comp)
    uf_sql = f"e.uf IN ({', '.join(repr(u) for u in ufs)})" if ufs else "TRUE"
    lookup_sql = ""
    if lookup_file:
        con.execute("CREATE TABLE lookup AS SELECT DISTINCT upper(trim(column0)) AS cnpj FROM read_csv(?, header=false, all_varchar=true)", [lookup_file.as_posix()])
        lookup_sql = " OR upper(e.cnpj_basico||e.cnpj_ordem||e.cnpj_dv) IN (SELECT cnpj FROM lookup)"
    rfsql.create_est_raw(con, comp, f"({uf_sql}) AND (e.situacao_cadastral = '{ACTIVE}'{lookup_sql})")
    total_lido = con.execute("SELECT count(*) FROM est_raw").fetchone()[0]
    con.execute(f"CREATE TABLE est_act AS SELECT * FROM est_raw WHERE situacao_cadastral = '{ACTIVE}'")
    log("est_filtrados", ativos=con.execute("SELECT count(*) FROM est_act").fetchone()[0], lidos_com_lookup=total_lido, segundos=round(time.time() - t0, 1))
    con.execute("CREATE TABLE emp_act AS SELECT * FROM " + rfsql.csv_expr(rfsql.find_csvs(comp, 'Empresas'), rfsql.EMP_COLS) +
                " WHERE upper(cnpj_basico) IN (SELECT DISTINCT upper(cnpj_basico) FROM est_act)")
    con.execute("CREATE TABLE sim_act AS SELECT * FROM " + rfsql.csv_expr(rfsql.find_csvs(comp, 'Simples'), rfsql.SIMPLES_COLS) +
                " WHERE upper(cnpj_basico) IN (SELECT DISTINCT upper(cnpj_basico) FROM est_act)")
    wide = rfsql.WIDE_SELECT.replace("FROM est_raw e", "FROM est_act e").replace("emp_raw", "emp_act").replace("sim_raw", "sim_act")
    con.execute(f"CREATE TABLE wide AS {wide}")

    def copy(sql: str, name: str, order: str | None = None) -> None:
        target = (out_dir / f"{name}.parquet").as_posix()
        body = f"SELECT * FROM ({sql})" + (f" ORDER BY {order}" if order else "")
        con.execute(f"COPY ({body}) TO '{target}' (FORMAT parquet, COMPRESSION zstd, COMPRESSION_LEVEL 9, ROW_GROUP_SIZE 122880)")

    copy("SELECT * FROM wide", "rf_estabelecimentos", "uf, mun_ibge, cnae, cnpj")
    copy("SELECT unnest(cnaes_sec) AS cnae, uf, cnpj FROM wide WHERE cnaes_sec IS NOT NULL", "rf_cnaes_secundarios", "cnae, uf, cnpj")
    copy("SELECT try_cast(codigo AS INTEGER) AS codigo, descricao FROM ref_cnaes", "rf_cnaes", "codigo")
    copy("SELECT i.ibge, i.nome, i.uf FROM ibge i", "rf_municipios", "ibge")
    copy("SELECT try_cast(codigo AS USMALLINT) AS codigo, descricao FROM ref_naturezas", "rf_naturezas", "codigo")
    copy("SELECT * FROM (VALUES (0::UTINYINT,'NAO INFORMADO'),(1,'MICRO EMPRESA'),(3,'EMPRESA DE PEQUENO PORTE'),(5,'DEMAIS')) t(codigo, descricao)", "rf_portes", "codigo")
    n_lookup = 0
    if lookup_file:
        copy(f"""SELECT upper(e.cnpj_basico||e.cnpj_ordem||e.cnpj_dv) AS cnpj, try_cast(e.situacao_cadastral AS UTINYINT) AS situacao,
                  {rfsql.DATE('e.data_situacao')} AS data_situacao, nullif(e.motivo_situacao,'') AS motivo
                  FROM est_raw e WHERE upper(e.cnpj_basico||e.cnpj_ordem||e.cnpj_dv) IN (SELECT cnpj FROM lookup)""", "rf_situacao_referenciados", "cnpj")
        n_lookup = con.execute("SELECT count(*) FROM lookup").fetchone()[0]

    q = con.execute("""SELECT count(*), count(*) FILTER (WHERE matriz), count(*) FILTER (WHERE tel1 IS NOT NULL OR tel2 IS NOT NULL), count(*) FILTER (WHERE email IS NOT NULL),
                       count(*) FILTER (WHERE mun_ibge IS NULL), count(*) FILTER (WHERE mei), count(DISTINCT left(cnpj,8)) FROM wide""").fetchone()
    por_uf = dict(con.execute("SELECT uf, count(*) FROM wide GROUP BY uf ORDER BY uf").fetchall())
    stats = {"competencia": comp, "ufs": ufs or "TODAS", "estabelecimentos_ativos": q[0], "matrizes": q[1], "com_telefone": q[2], "com_email": q[3],
             "sem_ibge": q[4], "mei": q[5], "empresas": q[6], "por_uf": por_uf, "lookup_cnpjs": n_lookup,
             "segundos": round(time.time() - t0, 1), "parquet_bytes": sum(p.stat().st_size for p in out_dir.glob("*.parquet"))}
    (out_dir / "_stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
    log("transform_ok", **{k: v for k, v in stats.items() if k != "por_uf"})
    return stats


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--competencia", required=True)
    ap.add_argument("--uf", default=config.PILOT_UF, help="UFs separadas por vírgula, ou ALL")
    ap.add_argument("--out", required=True, help="subpasta em parquet/<competencia>/")
    ap.add_argument("--lookup-cnpjs", help="arquivo (1 CNPJ por linha) cuja situação cadastral deve ser preservada mesmo se não ativos")
    ap.add_argument("--memory-limit", default=None, help="ex.: 8GB")
    a = ap.parse_args()
    ufs = None if a.uf.upper() == "ALL" else [u.strip().upper() for u in a.uf.split(",")]
    run(a.competencia, ufs, config.PARQUET_DIR / a.competencia / a.out, Path(a.lookup_cnpjs) if a.lookup_cnpjs else None, a.memory_limit)
    return 0


if __name__ == "__main__":
    sys.exit(main())
