#!/usr/bin/env python3
"""Apply the inspected Word11 repair to explicit Puzo members only."""
import hashlib, importlib.util, json, re, sys, zipfile
from pathlib import Path
from lxml import etree as E

spec=importlib.util.spec_from_file_location('word_repair',Path(__file__).with_name('repair-dark-arena-epub.py'))
repair=importlib.util.module_from_spec(spec);spec.loader.exec_module(repair)
SCOPES={
 'Ld0e62ddbef38db2a8f5fa08f0ef4d3c69d3ac511':[(None,'stylesheet.css')],
 'L2c07f59f9b88993e83a9721d909e4049fbd42944':[(r'The Last Don_split_.*\.htm','stylesheet.css')],
 'L6cd27d287bd329720d0a53edd735aeb64e5d52ce':[
   (r'OEBPS/book3/The Last Don_split_.*\.htm','OEBPS/book3/stylesheet.css'),
   (r'OEBPS/book8/The Dark Arena_split_.*\.htm','OEBPS/book8/stylesheet.css')]
}
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def make_candidate(source,target,scopes):
    assert not target.exists() and source.resolve()!=target.resolve()
    counts={'joined':0,'spacers':0,'documents':0};changes=[]
    styles={css for _,css in scopes}
    with zipfile.ZipFile(source) as before,zipfile.ZipFile(target,'w') as after:
        for info in before.infolist():
            original=before.read(info.filename);data=original
            if any(pattern and re.fullmatch(pattern,info.filename) for pattern,_ in scopes):
                assert b'Microsoft Word 11' in data and b'MsoNormal' in data,'Unrecognised conversion'
                data,j,s=repair.repair(data);counts['joined']+=j;counts['spacers']+=s;counts['documents']+=1
                a=E.fromstring(original);b=E.fromstring(data)
                assert sorted(a.xpath('//@id'))==sorted(b.xpath('//@id'))
                assert a.xpath('//@href')==b.xpath('//@href') and a.xpath('//@src')==b.xpath('//@src')
            elif info.filename in styles:
                data=repair.stylesheet(data)
            if data!=original:changes.append(info.filename)
            after.writestr(info,data)
    with zipfile.ZipFile(source) as a,zipfile.ZipFile(target) as b:
        assert a.namelist()==b.namelist() and b.testzip() is None
        if any(pattern for pattern,_ in scopes):assert counts['documents']>0 and counts['spacers']>100
        assert all(n in changes for n in styles)
        for n in a.namelist():
            if n not in changes:assert a.read(n)==b.read(n)
    return dict(counts,changedMembers=changes,originalSHA256=digest(source),candidateSHA256=digest(target))

def main():
    folder=Path(sys.argv[1]);audit=json.loads((folder/'audit.json').read_text());manifest=[]
    for row in audit:
        if row['id'] not in SCOPES:continue
        source=folder/(row['id']+'.epub');target=folder/(row['id']+'-reflow-v2.epub')
        result=make_candidate(source,target,SCOPES[row['id']])
        manifest.append(dict(id=row['id'],title=row['title'],candidate=target.name,**result))
    (folder/'repair-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    print(json.dumps(manifest,indent=2))
if __name__=='__main__':main()
