"""Prepare pinned local language servers; no global installs or PATH changes.

Run before collecting notices. --trim removes development source maps only after
their shipped-module inventory has been captured by collect_pyright_notices.py.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import shutil
import tarfile
import urllib.request
import zipfile
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[1]
PACK=ROOT/"language-tools"

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline",action="store_true")
    parser.add_argument("--trim",action="store_true")
    args=parser.parse_args()
    manifest=json.loads((PACK/"manifest.json").read_text())
    cache=ROOT/".tools/downloads";cache.mkdir(parents=True,exist_ok=True)
    target=PACK/"windows-x64";target.mkdir(parents=True,exist_ok=True)
    if not args.trim:
        for item in manifest["downloads"]:
            name=item["name"]
            if not name.endswith((".zip",".tgz")):continue
            assert Path(name).name==name
            path=cache/name
            if not path.exists():
                if args.offline:raise SystemExit("Missing cached download: "+name)
                request=urllib.request.Request(item["url"],headers={"User-Agent":"SportIDE-build"})
                path.write_bytes(urllib.request.urlopen(request,timeout=120).read())
            data=path.read_bytes();assert hashlib.new(item["algorithm"],data).hexdigest()==item["hash"],name
            if name.startswith("clangd-"):
                with zipfile.ZipFile(io.BytesIO(data)) as archive:
                    for entry in archive.infolist():
                        relative=Path(entry.filename);assert not relative.is_absolute() and ".." not in relative.parts
                    archive.extractall(target)
            elif name.startswith("node-"):
                folder=target/"node";folder.mkdir(exist_ok=True)
                prefix="node-v"+manifest["components"]["node"]+"-win-x64/"
                with zipfile.ZipFile(io.BytesIO(data)) as archive:
                    for leaf in ("node.exe","LICENSE"):(folder/leaf).write_bytes(archive.read(prefix+leaf))
            elif name.startswith("pyright-"):
                folder=target/"pyright";folder.mkdir(exist_ok=True)
                with tarfile.open(fileobj=io.BytesIO(data),mode="r:gz") as archive:
                    for entry in archive:
                        if not entry.isfile():continue
                        relative=Path(*Path(entry.name).parts[1:]);assert not relative.is_absolute() and ".." not in relative.parts
                        path=folder/relative;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(archive.extractfile(entry).read())
    else:
        version=json.loads((ROOT/"package.json").read_text())["version"]
        review=ROOT/"evidence"/version/"pyright-bundled-dependencies.json"
        if not review.exists():review=ROOT/"evidence/0.5.0/pyright-bundled-dependencies.json"
        assert review.is_file(),"Review bundled dependencies before trimming source maps"
        assert all(row["license"] in ("MIT","BSD-2-Clause","BSD-3-Clause","ISC","0BSD") for row in json.loads(review.read_text())["packages"])
        storage=ROOT/".tools/pyright-source-maps";storage.mkdir(exist_ok=True)
        for path in (target/"pyright/dist").glob("*.map"):
            destination=storage/path.name
            assert path.resolve().is_relative_to(target.resolve()) and destination.resolve().is_relative_to((ROOT/".tools").resolve())
            shutil.copy2(path,destination);path.unlink()
    subprocess.run([sys.executable,"-B",str(ROOT/"scripts/prepare_formatters.py"),*(["--offline"] if args.offline else [])],check=True)
    assert {p.name for p in target.iterdir()}-{"debugger"}=={"clangd_23.1.0","node","pyright","python-format"}
    manifest["components"].update({p["name"]:p["version"] for p in json.loads((PACK/"formatters.json").read_text())["packages"]})
    files=[{"path":p.relative_to(PACK).as_posix(),"bytes":p.stat().st_size,"sha256":hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(target.rglob("*")) if p.is_file()]
    manifest["files"]=files
    (PACK/"manifest.json").write_text(json.dumps(manifest,indent=2)+"\n")
    subprocess.run([sys.executable,"-B",str(ROOT/"scripts/prepare_debuggers.py"),*(["--offline"] if args.offline else [])],check=True)
    print(json.dumps({"files":len(files),"bytes":sum(f["bytes"]for f in files),"trimmed":args.trim}))

if __name__=="__main__":main()
