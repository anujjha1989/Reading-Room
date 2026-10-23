#!/usr/bin/env python3
"""Install the reviewed import helpers, with validation and recoverable backups."""
from pathlib import Path
import argparse, datetime, hashlib, json, shutil, subprocess

OLD_HOOK = '''if [ -f /opt/reading-room/tools/rr-cover-extract.py ]; then
  nohup python3 /opt/reading-room/tools/rr-cover-extract.py --local \\
    > "$DIR/local-cover-extract.log" 2>&1 < /dev/null &
fi'''
NEW_HOOK = '''if [ -f "$DIR/rr-cover-extract.py" ]; then
  nohup env READING_ROOM_CATALOG="$CATALOG" READING_ROOM_LOCAL_MAP="$LOCALMAP" \\
    READING_ROOM_COVER_ART="$DATA/covers" \\
    python3 "$DIR/rr-cover-extract.py" --local \\
    > "$DIR/local-cover-extract.log" 2>&1 < /dev/null &
fi'''

def repair_hook(text):
    if text.count(OLD_HOOK) != 1: raise ValueError('Expected exactly one obsolete cover hook')
    return text.replace(OLD_HOOK, NEW_HOOK)

def main():
    parser = argparse.ArgumentParser(); parser.add_argument('candidate', type=Path); parser.add_argument('--apply', action='store_true'); args = parser.parse_args()
    root = Path.home()/'app-restore'; scanner = root/'scanner'
    files = ['drive-scan.mjs', 'epub-import-metadata.py', 'rr-cover-extract.py']
    manifest = json.loads((args.candidate/'hashes.json').read_text())
    for name in files:
        p = args.candidate/name
        if hashlib.sha256(p.read_bytes()).hexdigest() != manifest[name]: raise ValueError('Hash mismatch: '+name)
        if name.endswith('.mjs'): subprocess.run(['/usr/local/bin/node','--check',str(p)],check=True)
        else: compile(p.read_text(),str(p),'exec')
    script = scanner/'rr-catalog-rebuild.sh'
    hook = repair_hook(script.read_text())
    subprocess.run(['bash','-n'],input=hook,text=True,check=True)
    subprocess.run(['python3','-c','import PIL'],check=True)
    if not args.apply: print('Helper hashes, syntax, hook and Pillow validated; no runtime changes.'); return
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup=root/'scanner-backups'/('embedded-imports-'+stamp); backup.mkdir(parents=True)
    for name in files+['rr-catalog-rebuild.sh']:
        target=scanner/name
        if target.exists(): shutil.copy2(target,backup/name)
    for name in files:
        temp=scanner/(name+'.new'); shutil.copy2(args.candidate/name,temp);temp.chmod(0o700);temp.replace(scanner/name)
    temp=script.with_name(script.name+'.new');temp.write_text(hook);shutil.copymode(script,temp);temp.replace(script)
    (backup/'new-files.json').write_text(json.dumps([name for name in files if not (backup/name).exists()]))
    print(json.dumps({'backup':str(backup),'installed':files,'hook':'active catalogue/local map/current cover cache'}))

if __name__=='__main__': main()
