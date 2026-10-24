#!/usr/bin/env python3
"""Read-only EPUB source-layout inventory for the scoped Puzo imports."""
import collections, concurrent.futures, hashlib, json, re, sys, urllib.request, zipfile
from pathlib import Path
from lxml import etree as E

def inspect(row,out):
    path=out/(row['id']+'.epub')
    data=urllib.request.urlopen('http://anujrpi.local:4311/api/book/'+row['id'],timeout=45).read()
    path.write_bytes(data)
    result={'id':row['id'],'title':row['title'],'sha256':hashlib.sha256(data).hexdigest(),'bytes':len(data),'documents':[],'css':{}}
    with zipfile.ZipFile(path) as z:
        for n in z.namelist():
            if n.endswith('.css'):
                css=z.read(n).decode('utf8',errors='replace')
                result['css'][n]={'wordRules':len(re.findall(r'\.MsoNormal',css)),'fixedWidths':re.findall(r'(?<![-\w])(?:width|height)\s*:\s*\d+(?:\.\d+)?(?:pt|px|in)',css)[:12], 'fontSizes':dict(collections.Counter(re.findall(r'font-size\s*:\s*([^;}]+)',css)))}
            if not n.lower().endswith(('.htm','.html','.xhtml')):continue
            try:root=E.fromstring(z.read(n),E.XMLParser(resolve_entities=False,no_network=True))
            except E.XMLSyntaxError:continue
            ps=root.findall('.//{*}p');texts=[''.join(p.itertext()).strip() for p in ps]
            classes=collections.Counter(p.get('class','') for p in ps)
            word=sum(1 for p in ps if 'MsoNormal' in p.get('class',''))
            blank=sum(1 for p,t in zip(ps,texts) if not t and not p.xpath('.//*[local-name()="img" or local-name()="svg"]'))
            fragments=sum(1 for a,b in zip(texts,texts[1:]) if len(a)>35 and not re.search(r'[.!?…:;][\"”’\x27)]?$',a) and re.match(r'^[a-z]',b))
            prose=[e for e in root.xpath('//*[local-name()="p" or local-name()="div"]') if not e.xpath('.//*[local-name()="p" or local-name()="div"]') and len(''.join(e.itertext()).strip())>150]
            samples=[re.search(r'[A-Za-z ,]{40,}', ''.join(e.itertext())) for e in prose]
            marker=next((m.group(0).strip()[:70] for m in samples if m),None)
            result['documents'].append({'name':n,'paragraphs':len(ps),'wordParagraphs':word,'blank':blank,'fragments':fragments,'classes':classes.most_common(4),'sample':texts[10:13],'proseBlocks':len(prose),'marker':marker})
    return result

def main():
    out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
    rows=json.load(urllib.request.urlopen('http://anujrpi.local:4311/catalog.json'))
    rows=[r for r in rows if r.get('author')=='Mario Puzo' and 'New Imports' in r.get('collections',[]) and r.get('format')=='EPUB']
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:results=list(pool.map(lambda r:inspect(r,out),rows))
    (out/'audit.json').write_text(json.dumps(results,ensure_ascii=False,indent=2)+'\n')
    for r in results:
        totals={k:sum(d[k] for d in r['documents']) for k in ['paragraphs','wordParagraphs','blank','fragments']}
        print(json.dumps(dict(title=r['title'],id=r['id'],**totals,css=r['css']),ensure_ascii=False))
if __name__=='__main__':main()
