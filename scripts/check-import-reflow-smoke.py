#!/usr/bin/env python3
"""Exercise installed scanner in disposable data, never the actual library."""
import importlib.util,json,os,shutil,subprocess,sys,tempfile,zipfile
from pathlib import Path
def main():
    helpers=Path(sys.argv[1]);raw=Path(sys.argv[2]);node=sys.argv[3] if len(sys.argv)>3 else 'node'
    spec=importlib.util.spec_from_file_location('layout',helpers/'epub-layout-check.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
    with tempfile.TemporaryDirectory(prefix='home-books-auto-reflow-') as d:
        p=Path(d);imports=p/'imports';imports.mkdir();auto=imports/'auto.epub';existing=imports/'existing.epub';shutil.copyfile(raw,auto);shutil.copyfile(raw,existing)
        original=m.digest(auto);paths={'Lauto':str(auto),'Lexisting':str(existing)}
        for book_id,fixed in [('Lclean',False),('Lreview',True)]:
            target=imports/(book_id+'.epub')
            with zipfile.ZipFile(target,'w') as z:
                z.writestr('META-INF/container.xml','<container><rootfiles><rootfile full-path="package.opf"/></rootfiles></container>')
                z.writestr('package.opf','<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Check Fixture</dc:title><dc:creator>Test Author</dc:creator>'+('<meta property="rendition:layout">pre-paginated</meta>' if fixed else '')+'</metadata></package>')
                z.writestr('text.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Normal publisher text remains untouched.</p></body></html>')
            paths[book_id]=str(target)
        catalog=p/'catalog.json';catalog.write_text(json.dumps([{'id':'Lexisting','title':'User title retained'}]));(p/'manifest.json').write_text(json.dumps([{'ID':i,'Path':'Books/New Imports/'+Path(f).name,'ModTime':'2000-01-01T00:00:00Z'} for i,f in paths.items()]));(p/'local-files.json').write_text(json.dumps(paths))
        before={i:m.digest(Path(f)) for i,f in paths.items()}
        env={**os.environ,'READING_ROOM_IMPORT_REFLOW':'1','READING_ROOM_REFLOW_BACKUPS':str(p/'backups')}
        command=[node,str(helpers/'drive-scan.mjs'),str(catalog),str(p/'manifest.json'),str(p/'next.json'),str(p/'summary.json')]
        subprocess.run(command,env=env,check=True)
        summary=json.loads((p/'summary.json').read_text());assert summary['added']==3 and summary['formatting']['checked']==3 and summary['formatting']['repaired']==1 and summary['formatting']['review']==1
        assert m.digest(auto)=='50e0b2fa8843f78d6ad69352504457142e09bea75cb724334b6e52be82b970b7','Real repair differs from browser-tested candidate'
        for i in ['Lexisting','Lclean','Lreview']:assert m.digest(Path(paths[i]))==before[i]
        assert m.digest(next((p/'backups').glob('*.epub')))==original
        rows=json.loads((p/'next.json').read_text());assert rows[0]=={'id':'Lexisting','title':'User title retained'};catalog.write_text(json.dumps(rows))
        after={i:m.digest(Path(f)) for i,f in paths.items()};subprocess.run(command,env=env,check=True)
        assert json.loads((p/'summary.json').read_text())['added']==0
        assert all(m.digest(Path(f))==after[i] for i,f in paths.items())
        print(json.dumps({'realWordRepairMatchesTestedCandidate':True,'repaired':1,'flagged':1,'clean':1,'existingUnchanged':True,'repeatNoop':True,'originalBackupVerified':True}))
if __name__=='__main__':main()
