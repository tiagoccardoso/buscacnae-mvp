"""Benchmark de consultas de pesquisa no MotherDuck (token somente leitura por padrão)."""
from __future__ import annotations

import argparse
import os
import statistics
import time
from concurrent.futures import ThreadPoolExecutor

import duckdb

import config

DB = "buscacnae_dev.main"
QUERIES = {
    # tabela-base (colunas inteiras): permite poda por zone map
    "cnae+municipio (tabela)": f"SELECT cnpj, razao_social, fantasia, tel1, email FROM {DB}.rf_estabelecimentos WHERE uf='PR' AND mun_ibge=? AND cnae=? ORDER BY cnpj LIMIT 50",
    "cnae+municipio+tel+email": f"SELECT count(*) FROM {DB}.rf_estabelecimentos WHERE uf='PR' AND mun_ibge=? AND cnae=? AND tel1 IS NOT NULL AND email IS NOT NULL",
    "cnae_secundario (indice)": f"SELECT e.cnpj, e.razao_social FROM {DB}.rf_cnaes_secundarios s JOIN {DB}.rf_estabelecimentos e USING (cnpj) WHERE s.cnae=? AND s.uf='PR' ORDER BY e.cnpj LIMIT 50",
    "cnpj (tabela)": f"SELECT * FROM {DB}.rf_estabelecimentos WHERE cnpj=?",
    # view de compatibilidade (cnae_principal como texto de 7 dígitos)
    "cnae+municipio (view)": f"SELECT cnpj, razao_social FROM {DB}.rf_catalogo_pesquisa WHERE uf='PR' AND municipio_ibge=? AND cnae_principal=lpad(?::VARCHAR,7,'0') ORDER BY cnpj LIMIT 50",
}


def conn(token_env: str):
    os.environ["motherduck_token"] = os.environ[token_env]
    return duckdb.connect("md:")


def timed(con, sql, params):
    t = time.perf_counter(); rows = con.execute(sql, params).fetchall(); return time.perf_counter() - t, len(rows)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--token-env", default="MOTHERDUCK_RO_TOKEN")
    ap.add_argument("--threads", type=int, default=8)
    a = ap.parse_args()
    con = conn(a.token_env)
    n = con.execute(f"SELECT count(*) FROM {DB}.rf_estabelecimentos").fetchone()[0]
    print("estabelecimentos visíveis:", n)
    ibge, cnae = con.execute(f"SELECT mun_ibge, cnae FROM {DB}.rf_estabelecimentos GROUP BY 1, 2 ORDER BY count(*) DESC LIMIT 1").fetchone()
    cnpj = con.execute(f"SELECT cnpj FROM {DB}.rf_estabelecimentos WHERE cnae=? LIMIT 1", [cnae]).fetchone()[0]
    params = {"cnae+municipio (tabela)": [ibge, cnae], "cnae+municipio+tel+email": [ibge, cnae], "cnae_secundario (indice)": [cnae], "cnpj (tabela)": [cnpj], "cnae+municipio (view)": [ibge, cnae]}
    for name, sql in QUERIES.items():
        ts = [timed(con, sql, params[name])[0] for _ in range(5)]
        print(f"{name:28s} p50={statistics.median(ts)*1000:7.0f} ms  min={min(ts)*1000:6.0f} ms  max={max(ts)*1000:6.0f} ms")
    # concorrência: cada thread com sua conexão
    def worker(_):
        c = conn(a.token_env); return [timed(c, QUERIES["cnae+municipio (tabela)"], params["cnae+municipio (tabela)"])[0] for _ in range(5)]
    t0 = time.perf_counter()
    with ThreadPoolExecutor(a.threads) as ex:
        allt = [x for r in ex.map(worker, range(a.threads)) for x in r]
    print(f"concorrência {a.threads}x5: total={time.perf_counter()-t0:.1f}s p50={statistics.median(allt)*1000:.0f} ms p95={sorted(allt)[int(len(allt)*.95)-1]*1000:.0f} ms")


if __name__ == "__main__":
    main()
