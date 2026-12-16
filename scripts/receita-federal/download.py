"""Conector de download dos Dados Abertos do CNPJ (Receita Federal).

Fonte oficial: compartilhamento WebDAV público em arquivos.receitafederal.gov.br.
- Lista competências (pastas AAAA-MM) e escolhe a mais recente.
- Lista arquivos com tamanho (PROPFIND). Download com retomada (Range) quando suportado.
- Integridade: tamanho final == Content-Length oficial e zipfile.testzip(). A fonte NÃO publica checksum.
- Idempotente: arquivo completo e íntegro não é baixado de novo. Log estruturado em JSON (stderr).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import requests

import config

NS = {"d": "DAV:"}
COMPETENCIA_RE = re.compile(r"^\d{4}-\d{2}$")


def log(event: str, **fields) -> None:
    print(json.dumps({"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "event": event, **fields}, ensure_ascii=False), file=sys.stderr, flush=True)


def session() -> requests.Session:
    s = requests.Session()
    s.auth = (config.RF_SHARE_TOKEN, "")
    s.headers["User-Agent"] = "buscacnae-rf-pipeline/1.0"
    return s


def propfind(s: requests.Session, path: str) -> list[dict]:
    for attempt in range(1, config.DOWNLOAD_RETRIES + 1):
        try:
            r = s.request("PROPFIND", f"{config.RF_WEBDAV_ROOT}/{path}", headers={"Depth": "1"}, timeout=config.HTTP_TIMEOUT)
            r.raise_for_status()
            break
        except requests.RequestException as e:
            log("propfind_error", path=path, attempt=attempt, error=str(e)[:160])
            if attempt == config.DOWNLOAD_RETRIES:
                raise
            time.sleep(2 * attempt)
    items = []
    for resp in ET.fromstring(r.content).findall("d:response", NS):
        href = resp.findtext("d:href", namespaces=NS) or ""
        name = href.rstrip("/").rsplit("/", 1)[-1]
        size = resp.findtext(".//d:getcontentlength", namespaces=NS)
        items.append({"name": name, "is_dir": href.endswith("/"), "size": int(size) if size else None,
                      "modified": resp.findtext(".//d:getlastmodified", namespaces=NS), "etag": resp.findtext(".//d:getetag", namespaces=NS)})
    return items[1:]  # primeiro item é a própria pasta


def list_competencias(s: requests.Session) -> list[str]:
    return sorted(i["name"] for i in propfind(s, "") if i["is_dir"] and COMPETENCIA_RE.match(i["name"]))


def required_files(files: list[dict], include_all_partitions: bool = True) -> list[dict]:
    wanted = set(config.REFERENCE_FILES)
    for prefix, n in config.PARTITIONED_FILES.items():
        wanted.update(f"{prefix}{i}" for i in range(n))
    out = [f for f in files if f["name"].endswith(".zip") and f["name"][:-4] in wanted]
    return sorted(out, key=lambda f: f["name"])


def zip_ok(path: Path) -> bool:
    try:
        with zipfile.ZipFile(path) as z:
            return z.testzip() is None
    except zipfile.BadZipFile:
        return False


def download_file(s: requests.Session, competencia: str, f: dict) -> str:
    dest_dir = config.RAW_DIR / competencia
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest, part = dest_dir / f["name"], dest_dir / (f["name"] + ".part")
    if dest.exists() and dest.stat().st_size == f["size"] and zip_ok(dest):
        log("skip_existing", file=f["name"], bytes=f["size"])
        return "skipped"
    url = f"{config.RF_WEBDAV_ROOT}/{competencia}/{f['name']}"
    for attempt in range(1, config.DOWNLOAD_RETRIES + 1):
        have = part.stat().st_size if part.exists() else 0
        if have > f["size"]:
            part.unlink(); have = 0
        try:
            headers = {"Range": f"bytes={have}-"} if have else {}
            with s.get(url, headers=headers, stream=True, timeout=config.HTTP_TIMEOUT) as r:
                if have and r.status_code != 206:  # servidor ignorou Range: recomeça
                    have = 0
                r.raise_for_status()
                with open(part, "ab" if have else "wb") as fh:
                    for chunk in r.iter_content(config.CHUNK):
                        fh.write(chunk)
            if part.stat().st_size != f["size"]:
                raise IOError(f"tamanho divergente: {part.stat().st_size} != {f['size']}")
            if not zip_ok(part):
                part.unlink(); raise IOError("zip corrompido")
            part.replace(dest)
            log("downloaded", file=f["name"], bytes=f["size"], attempt=attempt, resumed_from=have)
            return "downloaded"
        except (requests.RequestException, IOError) as e:
            log("download_error", file=f["name"], attempt=attempt, error=str(e)[:200])
            time.sleep(min(10 * 2 ** (attempt - 1), config.BACKOFF_MAX))
    raise RuntimeError(f"falha ao baixar {f['name']} após {config.DOWNLOAD_RETRIES} tentativas")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--competencia", help="AAAA-MM (padrão: a mais recente)")
    ap.add_argument("--only", help="lista separada por vírgula de prefixos (ex.: Cnaes,Municipios,Estabelecimentos)")
    ap.add_argument("--list", action="store_true", help="só lista competências e arquivos")
    a = ap.parse_args()
    s = session()
    comps = list_competencias(s)
    comp = a.competencia or comps[-1]
    if comp not in comps:
        log("competencia_inexistente", competencia=comp); return 2
    files = required_files(propfind(s, comp))
    if a.only:
        pref = tuple(a.only.split(","))
        files = [f for f in files if f["name"].startswith(pref)]
    total = sum(f["size"] for f in files)
    log("plan", competencia=comp, latest=comps[-1], files=len(files), total_bytes=total)
    if a.list:
        return 0
    stats = {"downloaded": 0, "skipped": 0}
    failed = []
    for f in files:
        try:
            result = download_file(s, comp, f)
            stats[result] += 1
            if result == "downloaded":
                time.sleep(config.PAUSE_BETWEEN_FILES)
        except RuntimeError as e:
            failed.append(f["name"]); log("file_failed", file=f["name"], error=str(e))
    log("done", competencia=comp, failed=failed, **stats)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
