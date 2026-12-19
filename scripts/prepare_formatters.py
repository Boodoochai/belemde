"""Reproduce the pinned pure-Python formatter without pip or global installs."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    pack = ROOT / 'language-tools'
    config = json.loads((pack / 'formatters.json').read_text())
    target = pack / 'windows-x64/python-format'
    vendor = target / 'vendor'
    vendor.mkdir(parents=True, exist_ok=True)
    for item in config['packages']:
        path = ROOT / '.tools/downloads' / item['filename']
        if not path.exists():
            if args.offline: raise SystemExit('Missing cached wheel: '+item['filename'])
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(urllib.request.urlopen(item['url'], timeout=60).read())
        data = path.read_bytes()
        assert hashlib.sha256(data).hexdigest() == item['sha256']
        notices = ROOT / Path(item['notice']).parent
        notices.mkdir(parents=True, exist_ok=True)
        license_found = False
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for entry in archive.namelist():
                relative = Path(entry)
                assert not relative.is_absolute() and '..' not in relative.parts
                if '.dist-info/' in entry:
                    if relative.name in ('LICENSE','METADATA'):
                        payload = archive.read(entry)
                        (notices / relative.name).write_bytes(payload)
                        if relative.name == 'LICENSE':
                            assert b'Permission is hereby granted' in payload
                            license_found = True
                elif entry.endswith('.py'):
                    out = vendor / relative
                    out.parent.mkdir(parents=True, exist_ok=True)
                    out.write_bytes(archive.read(entry))
        assert license_found
    (target / 'format.py').write_bytes((ROOT / 'scripts/python_format.py').read_bytes())
    manifest = json.loads((pack / 'manifest.json').read_text())
    manifest['components'].update({p['name']:p['version'] for p in config['packages']})
    manifest['files'] = [{'path':p.relative_to(pack).as_posix(),'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}
        for p in sorted((pack/'windows-x64').rglob('*')) if p.is_file()]
    (pack/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    print(json.dumps({'files':len(manifest['files']),'formatter_bytes':sum(p.stat().st_size for p in target.rglob('*') if p.is_file())}))

if __name__ == '__main__': main()
