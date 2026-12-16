"""Simula leitura remota (HTTP Range + latência fixa) do release e mede requisições/bytes/latência de consultas DuckDB.
Uso: python bench_remote.py --root C:/dev/receita-federal-data/r2-sim --latency-ms 100"""
from __future__ import annotations
import argparse, json, re, statistics, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import duckdb

STATS = {"req": 0, "bytes": 0}
LOCK = threading.Lock()


def make_handler(root: Path, latency: float):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        def log_message(self, *a): pass
        def _file(self):
            p = (root / self.path.lstrip("/").split("?")[0]).resolve()
            return p if root.resolve() in p.parents and p.is_file() else None
        def do_HEAD(self):
            time.sleep(latency); p = self._file()
            if not p: self.send_response(404); self.send_header("Content-Length", "0"); self.end_headers(); return
            with LOCK: STATS["req"] += 1
            self.send_response(200); self.send_header("Content-Length", str(p.stat().st_size)); self.send_header("Accept-Ranges", "bytes"); self.end_headers()
        def do_GET(self):
            time.sleep(latency); p = self._file()
            if not p: self.send_response(404); self.send_header("Content-Length", "0"); self.end_headers(); return
            size = p.stat().st_size; rng = self.headers.get("Range"); start, end = 0, size - 1
            if rng and (m := re.match(r"bytes=(\d*)-(\d*)", rng)):
                if m.group(1): start = int(m.group(1))
                if m.group(2): end = min(int(m.group(2)), size - 1)
                if not m.group(1): start = max(size - int(m.group(2)), 0); end = size - 1
            with p.open("rb") as f: f.seek(start); data = f.read(end - start + 1)
            with LOCK: STATS["req"] += 1; STATS["bytes"] += len(data)
            self.send_response(206 if rng else 200)
            self.send_header("Content-Length", str(len(data))); self.send_header("Accept-Ranges", "bytes")
            if rng: self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers(); self.wfile.write(data)
    return H


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--root", required=True); ap.add_argument("--latency-ms", type=float, default=100); ap.add_argument("--runs", type=int, default=5)
    a = ap.parse_args(); root = Path(a.root)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(root, a.latency_ms / 1000)); port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}/releases/2026-12"
    est, sec, mun = f"{base}/catalogo/uf=PR/part-000.parquet", f"{base}/indice_cnae_sec/uf=PR/part-000.parquet", f"{base}/referencias/rf_municipios.parquet"
    cases = {
        "cidade+cnae (Pato Branco)": f"SELECT cnpj,razao_social,fantasia,tel1,email,cnae FROM read_parquet('{est}') WHERE mun_ibge=4118501 AND cnae=4781400 ORDER BY cnpj LIMIT 1000",
        "contagem cidade+cnae": f"SELECT count(*) FROM read_parquet('{est}') WHERE mun_ibge=4118501 AND cnae=4781400",
        "cidade+cnae+tel+email (Curitiba)": f"SELECT cnpj,razao_social,tel1,email FROM read_parquet('{est}') WHERE mun_ibge=4106902 AND cnae=4781400 AND tel1 IS NOT NULL AND email IS NOT NULL ORDER BY cnpj LIMIT 1000",
        "estado+cnae (PR todo)": f"SELECT cnpj,razao_social,mun_ibge FROM read_parquet('{est}') WHERE cnae=9602501 ORDER BY cnpj LIMIT 1000",
        "cnae secundário (PR)": f"SELECT cnpj FROM read_parquet('{sec}') WHERE cnae=4781400 ORDER BY cnpj LIMIT 1000",
        "lookup por CNPJ": f"SELECT * FROM read_parquet('{est}') WHERE cnpj='00090986000100'",
        "ref municípios": f"SELECT ibge FROM read_parquet('{mun}') WHERE uf='PR' AND nome ILIKE 'pato branco'",
    }
    c = duckdb.connect(); c.execute("INSTALL httpfs; LOAD httpfs;")
    c.execute("SET enable_http_metadata_cache=true; SET enable_object_cache=true; SET threads=2; SET memory_limit='512MB'")
    out = []
    for name, sql in cases.items():
        lat, reqs, byts = [], [], []
        for i in range(a.runs):
            with LOCK: r0, b0 = STATS["req"], STATS["bytes"]
            t = time.perf_counter(); rows = c.execute(sql).fetchall(); dt = (time.perf_counter() - t) * 1000
            with LOCK: reqs.append(STATS["req"] - r0); byts.append(STATS["bytes"] - b0)
            lat.append(dt)
        out.append({"consulta": name, "linhas": len(rows), "1a_ms": round(lat[0]), "mediana_quente_ms": round(statistics.median(lat[1:])), "req_1a": reqs[0], "req_quente": reqs[-1], "MB_1a": round(byts[0] / 1e6, 2), "MB_quente": round(byts[-1] / 1e6, 2)})
    print(json.dumps({"latencia_simulada_ms": a.latency_ms, "resultados": out}, ensure_ascii=False, indent=1))
    srv.shutdown()

main()
