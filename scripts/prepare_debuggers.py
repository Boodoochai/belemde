"""Install a hash-pinned source-only debugpy into the private language package, without pip."""
import argparse,hashlib,json,urllib.request,zipfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
PACKAGE={"name":"debugpy","version":"1.8.17","filename":"debugpy-1.8.17-py2.py3-none-any.whl","url":"https://files.pythonhosted.org/packages/b0/d0/89247ec250369fc76db477720a26b2fce7ba079ff1380e4ab4529d2fe233/debugpy-1.8.17-py2.py3-none-any.whl","sha256":"60c7dca6571efe660ccb7a9508d73ca14b8796c4ed484c2002abba714226cfef","license":"MIT; vendored PyDev.Debugger EPL-1.0 and retained third-party notices"}
def main():
    ap=argparse.ArgumentParser();ap.add_argument('--offline',action='store_true');args=ap.parse_args()
    wheel=ROOT/'.tools/downloads'/PACKAGE['filename']
    if not wheel.exists():
        if args.offline:raise SystemExit('Missing pinned debugpy wheel')
        wheel.parent.mkdir(parents=True,exist_ok=True);wheel.write_bytes(urllib.request.urlopen(PACKAGE['url'],timeout=60).read())
    assert hashlib.sha256(wheel.read_bytes()).hexdigest()==PACKAGE['sha256']
    target=ROOT/'language-tools/windows-x64/debugger';target.mkdir(parents=True,exist_ok=True)
    notices=ROOT/'notices/debugpy-1.8.17';notices.mkdir(parents=True,exist_ok=True)
    excluded=[];files=[]
    with zipfile.ZipFile(wheel) as z:
        for name in z.namelist():
            p=Path(name);assert not p.is_absolute() and '..' not in p.parts
            if name.endswith('/'):continue
            if name.startswith('debugpy/'):
                if p.suffix in ['.dll','.pyd','.so','.exe']:excluded.append(name);continue
                out=target/p;out.parent.mkdir(parents=True,exist_ok=True);out.write_bytes(z.read(name));files.append(name)
            if p.name in ['LICENSE','METADATA','ThirdPartyNotices.txt']:
                (notices/p.name).write_bytes(z.read(name))
    (notices/'DISTRIBUTION.txt').write_text('Unmodified Python/source files from the pinned universal debugpy wheel. Optional native acceleration and attach/inject binaries are omitted. Launch uses pure-Python tracing; attach-to-process is not exposed. Vendored PyDev.Debugger source is supplied under its original EPL-1.0 and included notices. GDB is an external user-selected program and is not bundled.\n',encoding='utf-8')
    broker=ROOT/'scripts/debug_broker.mjs'
    if broker.exists():(target/'broker.mjs').write_bytes(broker.read_bytes())
    record={**PACKAGE,'files':files,'excluded_native_files':excluded,'notices':'notices/debugpy-1.8.17/LICENSE;notices/debugpy-1.8.17/ThirdPartyNotices.txt;notices/debugpy-1.8.17/DISTRIBUTION.txt'}
    (ROOT/'language-tools/debuggers.json').write_text(json.dumps(record,indent=2)+'\n',encoding='utf-8')
    manifest=json.loads((ROOT/'language-tools/manifest.json').read_text());manifest['components']['debugpy']=PACKAGE['version']
    manifest['files']=[{'path':p.relative_to(ROOT/'language-tools').as_posix(),'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted((ROOT/'language-tools/windows-x64').rglob('*')) if p.is_file()]
    (ROOT/'language-tools/manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'debugpy_files':len(files),'native_files_omitted':len(excluded)}))
if __name__=='__main__':main()
