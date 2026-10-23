#!/usr/bin/env python3
"""Review/backfill one author's local New Imports entries, never EPUB contents."""
import argparse, datetime, hashlib, importlib.util, json, os, re, subprocess, unicodedata
from pathlib import Path

def norm(text):
    return re.sub(r'[^a-z0-9]+',' ',unicodedata.normalize('NFKD',text).encode('ascii','ignore').decode().lower()).strip()

def main():
    p=argparse.ArgumentParser();p.add_argument('--author',required=True);p.add_argument('--apply',action='store_true');a=p.parse_args()
    root=Path.home()/'app-restore';scanner=root/'scanner';data=root/'data/home-books'
    live=Path(subprocess.check_output(['systemctl','--user','show','-p','WorkingDirectory','--value','home-books'],text=True).strip())
    if live.parent != root/'releases':raise ValueError('Unexpected service release')
    spec=importlib.util.spec_from_file_location('metadata',scanner/'epub-import-metadata.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    rows=json.loads((live/'site/catalog.json').read_text());mapping=json.loads((scanner/'local-files.json').read_text())
    corrections={key:json.loads((data/(key+'-fixes.json')).read_text()) for key in ['title','author']}
    changes=[]
    for row in rows:
        source=mapping.get(row['id'],'')
        if '/Books/Archive/New Imports/' not in source or not source.lower().endswith('.epub'):continue
        # Filename restricts scope, embedded author confirms identity before writes.
        if not all(part in norm(Path(source).name) for part in norm(a.author).split()):continue
        md=module.metadata(source)
        if norm(md.get('author','')) != norm(a.author):continue
        before=dict(row)
        for key in ['title','author']:
            if md.get(key) and row['id'] not in corrections[key] and not row.get(key+'Corrected'):
                row[key]=md[key]
        row['incomplete']=not bool(row.get('author'))
        if row.get('author'):row['workKey']=norm(row['title'])+'|'+norm(row['author'])
        row['url']='/api/book/'+row['id']
        changes.append({'id':row['id'],'before':before,'after':dict(row),'file':source,'sha256':hashlib.sha256(Path(source).read_bytes()).hexdigest()})
    assert changes,'No matching entries'
    stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    audit=root/'import-audits'/('metadata-'+stamp);audit.mkdir(parents=True)
    (audit/'plan.json').write_text(json.dumps(changes,ensure_ascii=False,indent=2))
    state=data/'library-state.json';state_hash=hashlib.sha256(state.read_bytes()).hexdigest()
    (audit/'state-sha256.txt').write_text(state_hash)
    if a.apply:
        (scanner/'catalog.next.json').write_text(json.dumps(rows,ensure_ascii=False))
        subprocess.run([str(scanner/'reading-room-apply-catalog')],check=True)
        assert hashlib.sha256(state.read_bytes()).hexdigest()==state_hash,'Reading state changed during installation'
        for change in changes:assert hashlib.sha256(Path(change['file']).read_bytes()).hexdigest()==change['sha256'],'Source EPUB changed'
        env=dict(os.environ,READING_ROOM_CATALOG=str(live/'site/catalog.json'),READING_ROOM_LOCAL_MAP=str(scanner/'local-files.json'),READING_ROOM_COVER_ART=str(data/'covers'))
        subprocess.run(['python3',str(scanner/'rr-cover-extract.py'),'--local']+['--id='+c['id'] for c in changes],env=env,check=True)
        missing=[c['after']['title'] for c in changes if not (data/'covers'/(c['id']+'.jpg')).exists()]
        (audit/'missing-covers.json').write_text(json.dumps(missing))
        print(json.dumps({'coversPresent':len(changes)-len(missing),'missingCovers':missing}))
    print(json.dumps({'applied':a.apply,'audit':str(audit),'books':len(changes),'titles':[c['after']['title'] for c in changes]},ensure_ascii=False))

if __name__=='__main__':main()
