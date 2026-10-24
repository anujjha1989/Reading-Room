#!/usr/bin/env python3
"""Guarded source-only installation of the three reviewed Puzo EPUB repairs."""
import datetime, hashlib, json, os, shutil, subprocess, sys, zipfile
from pathlib import Path
IDS={'Ld0e62ddbef38db2a8f5fa08f0ef4d3c69d3ac511','L2c07f59f9b88993e83a9721d909e4049fbd42944','L6cd27d287bd329720d0a53edd735aeb64e5d52ce'}
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def main():
    stage=Path(sys.argv[1]);audit=json.loads((stage/'audit.json').read_text());manifest=json.loads((stage/'repair-manifest.json').read_text())
    assert {r['id'] for r in manifest}==IDS and len(manifest)==3
    base=Path.home()/'app-restore';mapping=json.loads((base/'scanner/local-files.json').read_text())
    release=Path(subprocess.check_output(['systemctl','--user','show','-p','WorkingDirectory','--value','home-books'],text=True).strip())
    assert release.parent==base/'releases'
    catalog=release/'site/catalog.json';state=base/'data/home-books/library-state.json'
    assert json.loads((base/'data/home-books/scan-status.json').read_text()).get('state')=='ready'
    rows=json.loads(catalog.read_text());before_catalog=digest(catalog);before_state=digest(state)
    source_paths={r['id']:Path(mapping[r['id']]) for r in audit}
    for r in audit:
        src=source_paths[r['id']]
        assert src.parent==Path('/mnt/seagate/ReadingRoom/library/Books/Archive/New Imports') and src.suffix=='.epub'
        assert digest(src)==r['sha256'],f"Source changed: {r['title']}"
    for r in manifest:
        candidate=stage/r['candidate'];assert candidate.parent==stage and digest(candidate)==r['candidateSHA256']
        assert digest(source_paths[r['id']])==r['originalSHA256']
        with zipfile.ZipFile(candidate) as z:assert z.testzip() is None
    backup=base/'book-repair-backups'/('puzo-reflow-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'));backup.mkdir(parents=True)
    for p in [catalog,state]:shutil.copy2(p,backup/p.name)
    for r in manifest:shutil.copy2(source_paths[r['id']],backup/(r['id']+'.epub'))
    shutil.copy2(stage/'repair-manifest.json',backup/'repair-manifest.json')
    next_catalog=base/'scanner/catalog.next.json'
    if next_catalog.exists():shutil.copy2(next_catalog,backup/'catalog.next.previous.json')
    changed=[]
    try:
        for r in manifest:
            src=source_paths[r['id']];temp=src.with_name(src.name+'.reflow-staged')
            shutil.copyfile(stage/r['candidate'],temp);os.chmod(temp,src.stat().st_mode)
            assert digest(temp)==r['candidateSHA256'];os.replace(temp,src);changed.append(r['id'])
            row=next(x for x in rows if x['id']==r['id'])
            row['modified']=datetime.datetime.fromtimestamp(src.stat().st_mtime,datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
        assert digest(catalog)==before_catalog,'Concurrent catalogue change'
        next_catalog.write_text(json.dumps(rows,ensure_ascii=False,indent=2)+'\n')
        subprocess.run([str(base/'scanner/reading-room-apply-catalog')],check=True)
        for r in audit:
            expected=next((m['candidateSHA256'] for m in manifest if m['id']==r['id']),r['sha256'])
            assert digest(source_paths[r['id']])==expected
        assert digest(state)==before_state,'Reading state changed during install'
        receipt={'backup':str(backup),'changedBooks':changed,'unchangedBooks':len(audit)-len(changed),'readingStateUnchanged':True,'catalogEntries':len(rows)}
        (backup/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n');print(json.dumps(receipt))
    except BaseException:
        for book_id in changed:shutil.copy2(backup/(book_id+'.epub'),source_paths[book_id])
        shutil.copy2(backup/'catalog.json',catalog);subprocess.run(['systemctl','--user','restart','home-books'],check=True)
        print('Original EPUBs and catalogue restored',file=sys.stderr);raise
if __name__=='__main__':main()
