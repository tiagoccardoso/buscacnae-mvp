"""Validação do conjunto Parquet otimizado antes de publicar. exit 1 se algum teste crítico falhar."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import duckdb

import config
from download import log


def run(pq: Path) -> dict:
    con = duckdb.connect()
    P = lambda n: f"read_parquet('{(pq / (n + '.parquet')).as_posix()}')"
    one = lambda sql: con.execute(sql).fetchone()[0]
    E = P("rf_estabelecimentos")
    n = one(f"SELECT count(*) FROM {E}")
    c = {"estabelecimentos": n}
    c["cnpj_duplicados"] = n - one(f"SELECT count(DISTINCT cnpj) FROM {E}")
    c["cnpj_formato_invalido"] = one(f"SELECT count(*) FROM {E} WHERE NOT regexp_matches(cnpj, '^[0-9A-Z]{{12}}[0-9]{{2}}$')")
    c["sem_razao_social"] = one(f"SELECT count(*) FROM {E} WHERE razao_social IS NULL")
    c["cnae_fora_da_dimensao"] = one(f"SELECT count(*) FROM {E} e ANTI JOIN {P('rf_cnaes')} d ON d.codigo = e.cnae")
    c["natureza_fora_da_dimensao"] = one(f"SELECT count(*) FROM {E} e ANTI JOIN {P('rf_naturezas')} d ON d.codigo = e.natureza WHERE e.natureza IS NOT NULL")
    c["sem_municipio_ibge"] = one(f"SELECT count(*) FROM {E} WHERE mun_ibge IS NULL")
    c["datas_futuras"] = one(f"SELECT count(*) FROM {E} WHERE abertura > current_date")
    c["secundarios_orfaos"] = one(f"SELECT count(*) FROM {P('rf_cnaes_secundarios')} s ANTI JOIN {E} e USING (cnpj)")
    c["secundarios_divergentes"] = one(f"SELECT count(*) FROM (SELECT cnpj, len(cnaes_sec) a FROM {E} WHERE cnaes_sec IS NOT NULL) x FULL JOIN (SELECT cnpj, count(*) b FROM {P('rf_cnaes_secundarios')} GROUP BY cnpj) y USING (cnpj) WHERE coalesce(x.a,0) <> coalesce(y.b,0)")
    c["matrizes"] = one(f"SELECT count(*) FROM {E} WHERE matriz")
    c["sem_telefone_nem_email_mantidos"] = one(f"SELECT count(*) FROM {E} WHERE tel1 IS NULL AND tel2 IS NULL AND email IS NULL")
    c["pct_telefone"] = round(100 * one(f"SELECT avg((tel1 IS NOT NULL OR tel2 IS NOT NULL)::INT) FROM {E}"), 1)
    c["pct_email"] = round(100 * one(f"SELECT avg((email IS NOT NULL)::INT) FROM {E}"), 1)
    critical = ["cnpj_duplicados", "cnpj_formato_invalido", "datas_futuras", "secundarios_orfaos", "secundarios_divergentes", "cnae_fora_da_dimensao"]
    c["ok"] = n > 0 and all(c[k] == 0 for k in critical)
    log("validate", **c)
    return c


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--competencia", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    return 0 if run(config.PARQUET_DIR / a.competencia / a.out)["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
