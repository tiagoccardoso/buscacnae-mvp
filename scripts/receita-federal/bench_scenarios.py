"""Benchmark LOCAL dos cenários A–G de otimização (nada é enviado ao MotherDuck).

Estágio: lê uma vez os CSVs oficiais da UF (todas as situações) para stage_<uf>.duckdb; cada cenário
deriva Parquet a partir dele. Mede tamanho, colunas, linhas, tempo de geração, latência local de consulta
(p50/p95) e pico de memória do processo.
"""
from __future__ import annotations

import argparse
import json
import statistics
import time
from pathlib import Path

import psutil

import config
import rfsql
from download import log

PROC = psutil.Process()


def q(con, sql, params=None):
    return con.execute(sql, params or []).fetchall()


def stage(con, comp: str, uf: str) -> None:
    have = {r[0] for r in q(con, "SELECT table_name FROM information_schema.tables")}
    if {"est_raw", "emp_raw", "sim_raw", "ref_cnaes"} <= have:
        return
    t = time.time()
    rfsql.load_ibge(con); rfsql.load_reference(con, comp)
    rfsql.create_est_raw(con, comp, f"e.uf = '{uf}'")
    rfsql.create_emp_sim_raw(con, comp, restrict=True)
    log("stage_ok", uf=uf, est=q(con, "SELECT count(*) FROM est_raw")[0][0], segundos=round(time.time() - t, 1))


def copy(con, sql, path: Path, compression="snappy", level=None, rg=122880, order=None) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    body = f"SELECT * FROM ({sql})" + (f" ORDER BY {order}" if order else "")
    opt = f"FORMAT parquet, COMPRESSION {compression}, ROW_GROUP_SIZE {rg}" + (f", COMPRESSION_LEVEL {level}" if level else "")
    con.execute(f"COPY ({body}) TO '{path.as_posix()}' ({opt})")
    return path.stat().st_size


def latency(con, sql, params, runs=7):
    ts = []
    for _ in range(runs):
        t = time.perf_counter(); con.execute(sql, params).fetchall(); ts.append((time.perf_counter() - t) * 1000)
    ts.sort()
    return round(statistics.median(ts), 1), round(ts[max(0, int(len(ts) * .95) - 1)], 1)


def ncols(con, files):
    return sum(len(q(con, f"DESCRIBE SELECT * FROM read_parquet('{f.as_posix()}')")) for f in files)


def nrows(con, f):
    return q(con, f"SELECT count(*) FROM read_parquet('{f.as_posix()}')")[0][0]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--competencia", default="2026-12")
    ap.add_argument("--uf", default="PR")
    a = ap.parse_args()
    out = config.DATA_DIR / "bench" / a.uf
    con = rfsql.new_connection(str(config.DATA_DIR / f"stage_{a.uf.lower()}.duckdb"))
    stage(con, a.competencia, a.uf)

    # alvo da consulta: município e CNAE mais frequentes entre ativos
    rf_code, cnae_txt, ibge, cnae_int = q(con, """SELECT e.municipio_rf, e.cnae_principal, i.ibge, try_cast(e.cnae_principal AS INTEGER)
        FROM est_raw e LEFT JOIN ref_municipios_rf m ON m.codigo=e.municipio_rf LEFT JOIN ibge i ON i.chave=upper(strip_accents(m.descricao)) AND i.uf=e.uf
        WHERE e.situacao_cadastral='02' GROUP BY ALL ORDER BY count(*) DESC LIMIT 1""")[0]
    log("alvo_consulta", municipio_rf=rf_code, cnae=cnae_txt, ibge=ibge)

    con.execute("CREATE OR REPLACE TABLE est_act AS SELECT * FROM est_raw WHERE situacao_cadastral='02'")
    con.execute("CREATE OR REPLACE TABLE emp_act AS SELECT * FROM emp_raw WHERE upper(cnpj_basico) IN (SELECT DISTINCT upper(cnpj_basico) FROM est_act)")
    con.execute("CREATE OR REPLACE TABLE sim_act AS SELECT * FROM sim_raw WHERE upper(cnpj_basico) IN (SELECT DISTINCT upper(cnpj_basico) FROM est_act)")

    results = []
    q_raw = "SELECT cnpj_basico, cnpj_ordem, nome_fantasia FROM read_parquet(?) WHERE uf=? AND municipio_rf=? AND cnae_principal=? AND situacao_cadastral='02' ORDER BY cnpj_basico, cnpj_ordem LIMIT 50"
    q_new = "SELECT cnpj, razao_social, fantasia FROM read_parquet(?) WHERE uf=? AND mun_ibge=? AND cnae=? ORDER BY cnpj LIMIT 50"

    def record(name, files, rows, secs, qsql=None, qparams=None, note=""):
        size = sum(f.stat().st_size for f in files)
        p50 = p95 = None
        if qsql:
            p50, p95 = latency(con, qsql, qparams)
        r = {"cenario": name, "linhas_estab": rows, "arquivos": len(files), "colunas": ncols(con, files), "bytes": size,
             "mb": round(size / 1e6, 1), "gerar_s": round(secs, 1), "lat_p50_ms": p50, "lat_p95_ms": p95,
             "pico_mem_mb": round(getattr(PROC.memory_info(), "peak_wset", PROC.memory_info().rss) / 1e6), "nota": note}
        results.append(r); log("cenario", **r)

    def run(name, fn):
        t = time.time(); files, rows, qsql, qparams, note = fn(); record(name, files, rows, time.time() - t, qsql, qparams, note)

    def scn_A():
        d = out / "A"; f = [d / "est.parquet", d / "emp.parquet", d / "sim.parquet"]
        copy(con, "SELECT * FROM est_raw", f[0]); copy(con, "SELECT * FROM emp_raw", f[1]); copy(con, "SELECT * FROM sim_raw", f[2])
        return f, nrows(con, f[0]), q_raw, [f[0].as_posix(), a.uf, rf_code, cnae_txt], "tudo, VARCHAR, snappy, sem ordem"

    def scn_B():
        d = out / "B"; f = [d / "est.parquet", d / "emp.parquet", d / "sim.parquet"]
        copy(con, "SELECT * FROM est_act", f[0]); copy(con, "SELECT * FROM emp_raw", f[1]); copy(con, "SELECT * FROM sim_raw", f[2])
        return f, nrows(con, f[0]), q_raw, [f[0].as_posix(), a.uf, rf_code, cnae_txt], "só ativos; empresas/simples completos"

    def scn_C():
        d = out / "C"; f = [d / "est.parquet", d / "emp.parquet", d / "sim.parquet"]
        copy(con, "SELECT * FROM est_act", f[0]); copy(con, "SELECT * FROM emp_act", f[1]); copy(con, "SELECT * FROM sim_act", f[2])
        return f, nrows(con, f[0]), q_raw, [f[0].as_posix(), a.uf, rf_code, cnae_txt], "ativos + empresas/simples relacionados"

    def scn_D():
        d = out / "D"; f = [d / "est.parquet", d / "emp.parquet", d / "sim.parquet"]
        copy(con, """SELECT cnpj_basico, cnpj_ordem, cnpj_dv, matriz_filial, nome_fantasia, situacao_cadastral, data_inicio_atividade, cnae_principal, cnaes_secundarios,
                     tipo_logradouro, logradouro, numero, complemento, bairro, cep, uf, municipio_rf, ddd1, telefone1, ddd2, telefone2, email FROM est_act""", f[0])
        copy(con, "SELECT cnpj_basico, razao_social, natureza_juridica, capital_social, porte FROM emp_act", f[1])
        copy(con, "SELECT cnpj_basico, opcao_simples, opcao_mei FROM sim_act", f[2])
        return f, nrows(con, f[0]), q_raw, [f[0].as_posix(), a.uf, rf_code, cnae_txt], "campos essenciais, ainda VARCHAR"

    wide = rfsql.WIDE_SELECT.replace("FROM est_raw e", "FROM est_act e").replace("emp_raw", "emp_act").replace("sim_raw", "sim_act")
    con.execute(f"CREATE OR REPLACE TABLE wide AS {wide}")

    def scn_E():
        f = [out / "E" / "est.parquet"]; copy(con, "SELECT * FROM wide", f[0])
        return f, nrows(con, f[0]), q_new, [f[0].as_posix(), a.uf, ibge, cnae_int], "tabela larga tipada única, snappy, sem ordem, CNAE sec. LIST"

    def scn_F():
        f = [out / "F" / "est.parquet"]; copy(con, "SELECT * FROM wide", f[0], "zstd", order="uf, mun_ibge, cnae, cnpj")
        return f, nrows(con, f[0]), q_new, [f[0].as_posix(), a.uf, ibge, cnae_int], "E + ordem (uf,mun,cnae,cnpj) + zstd"

    def scn_G():
        d = out / "G"; f = [d / "est.parquet", d / "sec.parquet", d / "dim_cnae.parquet", d / "dim_mun.parquet", d / "dim_nat.parquet"]
        copy(con, "SELECT * EXCLUDE (cnaes_sec) FROM wide", f[0], "zstd", order="uf, mun_ibge, cnae, cnpj")
        copy(con, "SELECT unnest(cnaes_sec) AS cnae, cnpj, uf FROM wide WHERE cnaes_sec IS NOT NULL", f[1], "zstd", order="cnae, uf, cnpj")
        copy(con, "SELECT try_cast(codigo AS INTEGER) AS codigo, descricao FROM ref_cnaes", f[2], "zstd")
        copy(con, "SELECT i.ibge, i.nome, i.uf FROM ibge i", f[3], "zstd")
        copy(con, "SELECT try_cast(codigo AS USMALLINT) AS codigo, descricao FROM ref_naturezas", f[4], "zstd")
        return f, nrows(con, f[0]), q_new, [f[0].as_posix(), a.uf, ibge, cnae_int], "F + CNAE secundário relacional + dimensões pequenas (sem LIST)"

    for name, fn in [("A", scn_A), ("B", scn_B), ("C", scn_C), ("D", scn_D), ("E", scn_E), ("F", scn_F), ("G", scn_G)]:
        run(name, fn)

    # Variações isoladas sobre a tabela larga (tamanho em MB)
    var = {}
    v = out / "var"
    for name, kw in {"snappy": dict(compression="snappy"), "zstd_l3": dict(compression="zstd"), "zstd_l9": dict(compression="zstd", level=9),
                     "zstd_l3_rg1M": dict(compression="zstd", rg=1_000_000)}.items():
        var[f"compressao:{name}"] = copy(con, "SELECT * EXCLUDE (cnaes_sec) FROM wide", v / f"{name}.parquet", order="uf, mun_ibge, cnae, cnpj", **kw)
    for name, order in {"uf,mun,cnae,cnpj": "uf, mun_ibge, cnae, cnpj", "uf,cnae,mun,cnpj": "uf, cnae, mun_ibge, cnpj", "cnpj": "cnpj", "sem_ordem": None}.items():
        p = v / f"ord_{abs(hash(name))}.parquet"
        var[f"ordem:{name}"] = copy(con, "SELECT * EXCLUDE (cnaes_sec) FROM wide", p, "zstd", order=order)
        if order:
            var[f"ordem:{name}:lat_p50_ms"] = latency(con, q_new, [p.as_posix(), a.uf, ibge, cnae_int])[0]
    # CNAE secundário: LIST x relacional (tamanho + latência de "empresas com CNAE secundário X em UF")
    lp, rp = v / "sec_list.parquet", v / "sec_rel.parquet"
    var["sec:list_bytes"] = copy(con, "SELECT cnpj, uf, mun_ibge, cnae, cnaes_sec FROM wide", lp, "zstd", order="uf, mun_ibge, cnae, cnpj")
    var["sec:rel_bytes"] = copy(con, "SELECT unnest(cnaes_sec) AS cnae, cnpj, uf FROM wide WHERE cnaes_sec IS NOT NULL", rp, "zstd", order="cnae, uf, cnpj")
    var["sec:list_lat_p50_ms"] = latency(con, "SELECT cnpj FROM read_parquet(?) WHERE uf=? AND list_contains(cnaes_sec, ?) LIMIT 50", [lp.as_posix(), a.uf, cnae_int])[0]
    var["sec:rel_lat_p50_ms"] = latency(con, "SELECT cnpj FROM read_parquet(?) WHERE uf=? AND cnae=? LIMIT 50", [rp.as_posix(), a.uf, cnae_int])[0]
    var["sec:linhas_rel"] = nrows(con, rp)
    # CEP texto x inteiro, telefone texto x BIGINT
    var["cep:varchar_bytes"] = copy(con, "SELECT uf, mun_ibge, cnae, cnpj, cep FROM wide", v / "cep_v.parquet", "zstd", order="uf, mun_ibge, cnae, cnpj")
    var["cep:int_bytes"] = copy(con, "SELECT uf, mun_ibge, cnae, cnpj, try_cast(cep AS INTEGER) AS cep FROM wide", v / "cep_i.parquet", "zstd", order="uf, mun_ibge, cnae, cnpj")
    var["tel:varchar_bytes"] = copy(con, "SELECT uf, mun_ibge, cnae, cnpj, tel1, tel2 FROM wide", v / "tel_v.parquet", "zstd", order="uf, mun_ibge, cnae, cnpj")
    var["tel:bigint_bytes"] = copy(con, "SELECT uf, mun_ibge, cnae, cnpj, try_cast(tel1 AS BIGINT) AS tel1, try_cast(tel2 AS BIGINT) AS tel2 FROM wide", v / "tel_i.parquet", "zstd", order="uf, mun_ibge, cnae, cnpj")

    summary = {"uf": a.uf, "competencia": a.competencia, "cenarios": results, "variacoes": var,
               "totais": {"estab_todos": q(con, "SELECT count(*) FROM est_raw")[0][0], "estab_ativos": q(con, "SELECT count(*) FROM est_act")[0][0],
                          "empresas_ativas": q(con, "SELECT count(*) FROM emp_act")[0][0]}}
    (out / "resultado.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
