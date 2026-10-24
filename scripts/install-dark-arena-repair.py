#!/usr/bin/env python3
"""Install only the inspected Dark Arena source repair on the Pi, with rollback."""
import datetime, hashlib, json, os, shutil, subprocess, sys, zipfile
from pathlib import Path

SOURCE_HASH='d62d3a2fd5dfac78ee5e55d6bdc45a3e7de3b1f8a8babf17f755931c7caf1658'
CANDIDATE_HASH='e3d825de68dfb2a3c6300535a5289475f79b5b0f890ddae3aa3771cc2096ced0'
BOOK_ID='Ld0e62ddbef38db2a8f5fa08f0ef4d3c69d3ac511'
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def main():
    candidate=Path(sys.argv[1]);assert digest(candidate)==CANDIDATE_HASH
    with zipfile.ZipFile(candidate) as z:assert z.testzip() is None
    base=Path.home()/'app-restore'
    release=Path(subprocess.check_output(['systemctl','--user','show','-p','WorkingDirectory','--value','home-books'],text=True).strip())
    assert release.parent==base/'releases'
    source=Path('/mnt/seagate/ReadingRoom/library/Books/Archive/New Imports/The Dark Arena{Puzo, Mario}(2004, Ballantine){4436609} libgen.li.epub')
    assert digest(source)==SOURCE_HASH,'Source changed since inspection; stop'
    catalog=release/'site/catalog.json';state=base/'data/home-books/library-state.json'
    status=json.loads((base/'data/home-books/scan-status.json').read_text())
    assert status.get('state')=='ready','Scanner is busy'
    rows=json.loads(catalog.read_text());row=next(x for x in rows if x['id']==BOOK_ID)
    before_state=digest(state);before_catalog=digest(catalog)
    backup=base/'book-repair-backups'/('dark-arena-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    backup.mkdir(parents=True)
    for src,name in [(source,'original.epub'),(catalog,'catalog.json'),(state,'library-state.json')]:shutil.copy2(src,backup/name)
    temp=source.with_name(source.name+'.reflow-staged')
    try:
        shutil.copyfile(candidate,temp);os.chmod(temp,source.stat().st_mode)
        assert digest(temp)==CANDIDATE_HASH and digest(catalog)==before_catalog
        os.replace(temp,source)
        row['modified']=datetime.datetime.fromtimestamp(source.stat().st_mtime,datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
        next_catalog=base/'scanner/catalog.next.json'
        if next_catalog.exists():shutil.copy2(next_catalog,backup/'catalog.next.previous.json')
        next_catalog.write_text(json.dumps(rows,ensure_ascii=False,indent=2)+'\n')
        subprocess.run([str(base/'scanner/reading-room-apply-catalog')],check=True)
        assert digest(source)==CANDIDATE_HASH and digest(state)==before_state
        receipt={'bookId':BOOK_ID,'originalSHA256':SOURCE_HASH,'installedSHA256':CANDIDATE_HASH,'backup':str(backup),'readingStateUnchanged':True,'modified':row['modified']}
        (backup/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
        print(json.dumps(receipt))
    except BaseException:
        shutil.copy2(backup/'original.epub',source)
        shutil.copy2(backup/'catalog.json',catalog)
        subprocess.run(['systemctl','--user','restart','home-books'],check=True)
        print('Original EPUB and catalogue restored',file=sys.stderr)
        raise
    finally:
        if temp.exists():temp.unlink()
if __name__=='__main__':main()
