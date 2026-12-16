"""Descompacta, de forma controlada, os ZIPs baixados de uma competência.

Os ZIPs da RF contêm um único CSV (Latin-1, ';', sem cabeçalho). A extração é idempotente
e limitada: nomes com caminho ('..', '/') são rejeitados (zip-slip).
"""
from __future__ import annotations

import argparse
import sys
import zipfile
from pathlib import Path

import config
from download import log


# Bytes 0x80-0x9F são caracteres de controle (não texto) em Latin-1/CP1252 e aparecem
# esporadicamente na fonte; viram '?' e são contados. Resto: Latin-1 -> UTF-8 (1 byte -> 1 char).
_C1 = bytes.maketrans(bytes(range(0x80, 0xA0)), b"?" * 32)
_C1_BYTES = bytes(range(0x80, 0xA0))


def extract_zip(zip_path: Path, dest_dir: Path) -> list[Path]:
    dest_dir.mkdir(parents=True, exist_ok=True)
    out = []
    with zipfile.ZipFile(zip_path) as z:
        for info in z.infolist():
            name = Path(info.filename)
            if info.is_dir() or name.is_absolute() or ".." in name.parts or len(name.parts) != 1:
                raise ValueError(f"entrada de ZIP inválida: {info.filename!r}")
            target = dest_dir / name.name
            marker = target.with_suffix(target.suffix + ".done")
            if target.exists() and marker.exists() and marker.read_text() == str(info.file_size):
                log("extract_skip", file=target.name); out.append(target); continue
            tmp = target.with_suffix(target.suffix + ".part")
            c1 = 0
            with z.open(info) as src, open(tmp, "wb") as dst:
                while chunk := src.read(config.CHUNK):
                    c1 += len(chunk) - len(chunk.translate(None, _C1_BYTES))
                    dst.write(chunk.translate(_C1).decode("latin-1").encode("utf-8"))
            tmp.replace(target)
            marker.write_text(str(info.file_size))
            log("extracted", file=target.name, bytes_source=info.file_size, bytes_utf8=target.stat().st_size, bytes_controle_substituidos=c1); out.append(target)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--competencia", required=True)
    ap.add_argument("--only", help="prefixos separados por vírgula")
    a = ap.parse_args()
    pref = tuple(a.only.split(",")) if a.only else ()
    for z in sorted((config.RAW_DIR / a.competencia).glob("*.zip")):
        if pref and not z.name.startswith(pref):
            continue
        extract_zip(z, config.EXTRACT_DIR / a.competencia / z.stem)
    return 0


if __name__ == "__main__":
    sys.exit(main())
