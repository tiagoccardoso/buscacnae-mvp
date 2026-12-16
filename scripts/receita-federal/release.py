"""Gera um release publicável (layout do R2) a partir do Parquet transformado. Local; nada é enviado.

releases/AAAA-MM/{catalogo/uf=XX/part-000.parquet, indice_cnae_sec/uf=XX/part-000.parquet, referencias/*.parquet, manifest.json}
O manifest.json lista tamanho, sha256, linhas e estatísticas por arquivo; manifests/current.json aponta para o release homologado.
"""
from __future__ import annotations
import argparse, hashlib, json, shutil, sys, time
from pathlib import Path
import duckdb
import config

SCHEMA_VERSION = "rf-r2-v1"
ROW_GROUP = 122880


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--competencia", required=True)
    ap.add_argument("--src", required=True, help="subpasta de parquet transformada (ex.: pr_otimizado)")
    ap.add_argument("--out", required=True, help="pasta raiz de saída (simula o bucket)")
    ap.add_argument("--zstd-level", type=int, default=9)
    a = ap.parse_args()
    src = config.PARQUET_DIR / a.competencia / a.src
    root = Path(a.out) / "releases" / a.competencia
    if root.exists():
        shutil.rmtree(root)
    con = duckdb.connect()
    files, t0 = [], time.time()

    def reg(rel: str, rows: int | None, extra: dict | None = None):
        p = root / rel
        files.append({"path": f"releases/{a.competencia}/{rel}", "bytes": p.stat().st_size, "sha256": sha256(p), "rows": rows, **(extra or {})})

    ufs = [r[0] for r in con.execute(f"SELECT DISTINCT uf FROM read_parquet('{(src/'rf_estabelecimentos.parquet').as_posix()}') ORDER BY 1").fetchall()]
    total = 0
    for uf in ufs:
        for name, order, rel in (("rf_estabelecimentos", "mun_ibge, cnae, cnpj", "catalogo"), ("rf_cnaes_secundarios", "cnae, cnpj", "indice_cnae_sec")):
            d = root / rel / f"uf={uf}"
            d.mkdir(parents=True, exist_ok=True)
            out = d / "part-000.parquet"
            s = (src / f"{name}.parquet").as_posix()
            con.execute(f"COPY (SELECT * FROM read_parquet('{s}') WHERE uf = '{uf}' ORDER BY {order}) TO '{out.as_posix()}' (FORMAT parquet, COMPRESSION zstd, COMPRESSION_LEVEL {a.zstd_level}, ROW_GROUP_SIZE {ROW_GROUP})")
            n = con.execute(f"SELECT count(*) FROM read_parquet('{out.as_posix()}')").fetchone()[0]
            if rel == "catalogo":
                total += n
            reg(f"{rel}/uf={uf}/part-000.parquet", n, {"uf": uf})
    (root / "referencias").mkdir(parents=True, exist_ok=True)
    for ref in ("rf_cnaes", "rf_municipios", "rf_naturezas", "rf_portes"):
        shutil.copy2(src / f"{ref}.parquet", root / "referencias" / f"{ref}.parquet")
        reg(f"referencias/{ref}.parquet", con.execute(f"SELECT count(*) FROM read_parquet('{(root/'referencias'/(ref+'.parquet')).as_posix()}')").fetchone()[0])
    manifest = {
        "versao_esquema": SCHEMA_VERSION, "competencia": a.competencia, "release_id": f"{a.competencia}-{int(t0)}",
        "importado_em": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "escopo_ufs": ufs,
        "estabelecimentos_ativos": total, "arquivos": files, "bytes_total": sum(f["bytes"] for f in files),
    }
    (root / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    cur = Path(a.out) / "manifests"
    cur.mkdir(parents=True, exist_ok=True)
    (cur / "current.json").write_text(json.dumps({"competencia": a.competencia, "release_id": manifest["release_id"], "manifest": f"releases/{a.competencia}/manifest.json", "versao_esquema": SCHEMA_VERSION}, indent=2), encoding="utf-8")
    print(json.dumps({"event": "release_ok", "arquivos": len(files), "bytes_total": manifest["bytes_total"], "estabelecimentos": total}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
