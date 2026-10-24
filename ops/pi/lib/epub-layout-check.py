#!/usr/bin/env python3
"""Bounded, conservative new-import reflow checks and reversible Word11 repair."""
import hashlib, importlib.util, json, os, posixpath, re, shutil, sys, tempfile, zipfile
from pathlib import Path
from urllib.parse import unquote
from lxml import etree as E
spec=importlib.util.spec_from_file_location('word_reflow',Path(__file__).with_name('epub-word-reflow.py'))
core=importlib.util.module_from_spec(spec);spec.loader.exec_module(core)
VERSION=1
def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    return h.hexdigest()
def xml(data):
    if b'<!ENTITY' in data.upper():raise ValueError('Custom XML entities require review')
    return E.fromstring(data,E.XMLParser(resolve_entities=False,no_network=True))
def profile(data):
    root=xml(data);ps=root.findall('.//{*}p');texts=[''.join(p.itertext()).strip() for p in ps]
    blank=sum(not t and not p.xpath('.//*[local-name()="img" or local-name()="svg"]') for p,t in zip(ps,texts))
    fragments=sum(bool(len(a)>35 and not re.search(r'[.!?…:;][\"”’\x27)]?$',a) and re.match(r'^[a-z]',b)) for a,b in zip(texts,texts[1:]))
    word=sum(bool(re.fullmatch(r'MsoNormal\d*',p.get('class',''))) for p in ps)
    refs=[unquote(e.get('href','')).split('#')[0] for e in root.findall('.//{*}link') if e.get('rel')=='stylesheet']
    return dict(root=root,p=len(ps),blank=blank,fragments=fragments,word=word,word11=b'Microsoft Word 11' in data,refs=refs,text=len(''.join(root.itertext())))
def recognised_css(data):
    css=data.decode('utf8')
    return (len(set(re.findall(r'\.MsoNormal\d*\b',css)))>=20
            and bool(re.search(r'margin-right\s*:\s*\d+(?:\.\d+)?pt',css))
            and bool(re.search(r'font-size\s*:\s*1\.41667em',css))
            and bool(re.search(r'font-size\s*:\s*0\.70588em',css)))
def inspect(z):
    infos=z.infolist();names=[i.filename for i in infos]
    if len(infos)>5000 or len(names)!=len(set(names)) or sum(i.file_size for i in infos)>256*1024*1024:raise ValueError('Archive exceeds safe inspection limits')
    for i in infos:
        if i.flag_bits&1 or i.file_size>32*1024*1024 or i.filename.startswith('/') or '..' in i.filename.split('/'):raise ValueError('Unsupported archive structure')
        if i.file_size>1024*1024 and i.file_size/max(1,i.compress_size)>200:raise ValueError('Archive compression requires review')
    docs={};css={};fixed=False;special=False
    for i in infos:
        n=i.filename
        if not n.lower().endswith(('.htm','.html','.xhtml','.css','.opf')):continue
        if i.file_size>4*1024*1024:raise ValueError('Document exceeds safe inspection limits')
        data=z.read(n)
        if n.endswith('.css'):css[n]=data
        elif n.endswith('.opf'):
            root=xml(data)
            fixed|=any((e.get('property')=='rendition:layout' and (e.text or '').strip()=='pre-paginated') or (e.get('name')=='fixed-layout' and e.get('content')=='true') for e in root.findall('.//{*}meta'))
            md=root.find('{*}metadata')
            special|=md is not None and any(re.search(r'\b(poetry|poems?|verse|screenplay|scripts?|drama)\b',''.join(e.itertext()),re.I) for e in md if E.QName(e).localname in ['title','subject','type'])
        else:docs[n]=profile(data)
    if fixed:return {},{},'Fixed-layout EPUB: needs manual review'
    chosen_docs=set();chosen_css=set();uncertain=[]
    for name,data in css.items():
        if not recognised_css(data):continue
        linked=[(n,p) for n,p in docs.items() if any(posixpath.normpath(posixpath.join(posixpath.dirname(n),ref))==name for ref in p['refs'])]
        prose=[(n,p) for n,p in linked if p['p']>20 or p['text']>500]
        if not prose:continue
        total=sum(p['p'] for _,p in prose);blank=sum(p['blank'] for _,p in prose);fragments=sum(p['fragments'] for _,p in prose)
        known=not special and not re.search(rb'@(media|supports|container)\b',data) and all(p['word11'] and p['p'] and p['word']/p['p']>=.95 and not p['root'].xpath('//*[local-name()="table" or local-name()="pre" or local-name()="svg"]') and not any(re.search(r'(?:font-size|width|position)\s*:',s) for s in p['root'].xpath('//@style')) for _,p in prose)
        if known and total>=200 and blank>=100 and blank/total>=.35 and fragments>=5 and fragments/total>=.02:
            chosen_css.add(name);chosen_docs.update(n for n,_ in prose)
        else:uncertain.append('Word conversion does not match the safe repair signature')
    # Word-like damage without the recognised stylesheet must never be rewritten.
    if any(p['word11'] and p['blank']>=100 and p['blank']/max(1,p['p'])>=.35 and n not in chosen_docs for n,p in docs.items()):uncertain.append('Unrecognised Word layout needs review')
    return {n:docs[n] for n in chosen_docs},{n:css[n] for n in chosen_css},'; '.join(dict.fromkeys(uncertain))
def validate(original,candidate,changed):
    with zipfile.ZipFile(original) as a,zipfile.ZipFile(candidate) as b:
        if a.namelist()!=b.namelist() or b.testzip() is not None:raise ValueError('EPUB archive verification failed')
        for n in a.namelist():
            old,new=a.read(n),b.read(n)
            if n not in changed:
                if old!=new:raise ValueError('An unaffected EPUB member changed')
            elif not n.endswith('.css'):
                x,y=xml(old),xml(new)
                if re.sub(r'\s+','',core.words(x))!=re.sub(r'\s+','',core.words(y)):raise ValueError('Wording verification failed')
                for attr in ['id','href','src']:
                    if x.xpath('//@'+attr)!=y.xpath('//@'+attr):raise ValueError('Chapter/link/artwork verification failed')
def check(book_id,path,backups,apply=True):
    path=Path(path);backups=Path(backups)
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',book_id):raise ValueError('Unsafe book identity')
    if path.is_symlink() or path.suffix.lower()!='.epub' or path.stat().st_size>128*1024*1024:raise ValueError('Unsupported source; manual review needed')
    original_hash=digest(path);source_stat=path.stat()
    with zipfile.ZipFile(path) as z:docs,styles,warning=inspect(z)
    if not docs:return {'status':'review' if warning else 'clean','reason':warning or 'No recognised reflow defect'}
    if warning:return {'status':'review','reason':warning} # uncertain mixed content stays wholly untouched
    if not apply:return {'status':'repairable','reason':'Recognised Word11 print-line conversion'}
    if path.parent.resolve()==backups.resolve() or path.parent.resolve() in backups.resolve().parents:raise ValueError('Backups must be outside the import folder')
    backups.mkdir(parents=True,exist_ok=True)
    backup=backups/(book_id+'-'+original_hash+'.epub')
    if backup.exists():
        if digest(backup)!=original_hash:raise ValueError('Original backup hash mismatch')
    else:
        with backup.open('xb') as out,path.open('rb') as src:shutil.copyfileobj(src,out);out.flush();os.fsync(out.fileno())
    if digest(backup)!=original_hash:raise ValueError('Original backup verification failed')
    fd,temp_name=tempfile.mkstemp(prefix='.'+path.stem[:35]+'-reflow-',suffix='.tmp',dir=path.parent);os.close(fd);temp=Path(temp_name)
    replaced=False
    try:
        counts={'joined':0,'spacers':0};changed=set(docs)|set(styles)
        with zipfile.ZipFile(path) as a,zipfile.ZipFile(temp,'w') as b:
            for info in a.infolist():
                data=a.read(info.filename)
                if info.filename in docs:
                    data,j,s=core.repair(data);counts['joined']+=j;counts['spacers']+=s
                elif info.filename in styles:data=core.stylesheet(data)
                b.writestr(info,data)
        validate(path,temp,changed)
        if digest(path)!=original_hash or path.stat().st_mtime_ns!=source_stat.st_mtime_ns:raise ValueError('Source changed during inspection')
        expected=digest(temp);os.chmod(temp,source_stat.st_mode)
        with temp.open('rb') as f:os.fsync(f.fileno())
        os.replace(temp,path);replaced=True
        if digest(path)!=expected:raise ValueError('Installed EPUB hash mismatch')
        result={'status':'repaired','reason':'Word11 paragraph/font layout repaired','backup':str(backup),'originalSHA256':original_hash,'repairedSHA256':expected,**counts,'version':VERSION}
        receipt=backups/(book_id+'-'+original_hash+'.json');receipt.write_text(json.dumps(result,indent=2)+'\n')
        return result
    except BaseException:
        if replaced:
            shutil.copy2(backup,temp);os.utime(temp,ns=(source_stat.st_atime_ns,source_stat.st_mtime_ns));os.replace(temp,path)
        raise
    finally:
        if temp.exists():temp.unlink()
def batch(paths,backups):
    results={}
    for book_id,path in paths.items():
        try:results[book_id]=check(book_id,path,backups)
        except Exception as e:results[book_id]={'status':'review','reason':str(e)[:180]}
    return results
if __name__=='__main__':json.dump(batch(json.load(sys.stdin),sys.argv[1]),sys.stdout,ensure_ascii=False)
