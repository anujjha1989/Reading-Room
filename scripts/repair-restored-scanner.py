#!/usr/bin/env python3
"""Make restored user-mode scanners follow the active release; dry-run by default."""
from pathlib import Path
import argparse, datetime, json, re, shutil, subprocess

def patched(text, variable):
    pattern = rf'^{variable}=(?:"[^"\n]*home-books-v\d+/site/catalog\.json"|[^\n]*home-books-v\d+/site/catalog\.json)$'
    matches = list(re.finditer(pattern, text, re.M))
    if len(matches) != 1:
        raise ValueError(f'Expected one version-pinned {variable}, found {len(matches)}')
    block = '''# Resolve the running release, not the restoration-day version.
LIVE_RELEASE=$(systemctl --user show -p WorkingDirectory --value home-books)
case "$LIVE_RELEASE" in
  "$HOME"/app-restore/releases/home-books-v[0-9]*) ;;
  *) echo "Cannot identify active Home Books release" >&2; exit 1 ;;
esac
test -f "$LIVE_RELEASE/site/catalog.json" || { echo "Active catalogue missing" >&2; exit 1; }
''' + variable + '="$LIVE_RELEASE/site/catalog.json"'
    return re.sub(pattern, lambda _: block, text, count=1, flags=re.M)

def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--apply', action='store_true'); args = parser.parse_args()
    root = Path.home() / 'app-restore'
    specs = [('rr-catalog-rebuild.sh', 'CATALOG'), ('reading-room-apply-catalog', 'TARGET')]
    candidates = []
    for name, var in specs:
        path = root / 'scanner' / name
        candidates.append((path, patched(path.read_text(), var)))
    for path, text in candidates:
        subprocess.run(['bash' if path.suffix == '.sh' else 'sh', '-n'], input=text, text=True, check=True)
    if not args.apply:
        print('Validated repair for both scanner paths; no changes written.'); return
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup = root / 'scanner-backups' / ('active-release-' + stamp)
    backup.mkdir(parents=True, exist_ok=False)
    for path, text in candidates:
        shutil.copy2(path, backup / path.name)
        temp = path.with_name(path.name + '.repair')
        temp.write_text(text); shutil.copymode(path, temp); temp.replace(path)
    print(json.dumps({'backup': str(backup), 'updated': [str(p) for p, _ in candidates]}))

if __name__ == '__main__': main()
