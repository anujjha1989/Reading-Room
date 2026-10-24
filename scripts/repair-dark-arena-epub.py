#!/usr/bin/env python3
"""Repair the supplied Word/OCR Dark Arena edition, not the app renderer."""
import argparse, hashlib, json, re, zipfile
from pathlib import Path
from lxml import etree as E

X='http://www.w3.org/1999/xhtml'
def words(tree):
    body=tree.find('{*}body')
    return re.sub(r'\s+',' ',''.join(body.itertext())).strip()

def repair(data):
    tree=E.fromstring(data,E.XMLParser(resolve_entities=False,no_network=True))
    before=re.sub(r'\s+','',words(tree)); joined=0; spacers=0
    for parent in list(tree.iter()):
        previous=None
        for element in list(parent):
            if element.tag != '{'+X+'}p': previous=None;continue
            text=''.join(element.itertext()).strip()
            if not text and not element.xpath('.//*[local-name()="img" or local-name()="svg"]'):
                # Word emitted multiple nonbreaking-space paragraphs for vertical
                # positioning. Retain any anchors, not print-page spacer geometry.
                if element.get('id') or element.xpath('.//*[@id]'):
                    element.tag='{'+X+'}span';element.attrib.pop('class',None)
                else:parent.remove(element)
                spacers+=1;previous=None;continue
            if previous is not None and text:
                last=''.join(previous.itertext()).strip()
                continuation=(len(last)>35 and not re.search(r'[.!?…:;][\"”’\x27)]?$',last) and re.match(r'^[a-z]',text))
                if continuation:
                    # Keep the former paragraph as an inline anchor container so
                    # named links survive; all its text/emphasis stays in order.
                    element.tag='{'+X+'}span';element.attrib.pop('class',None)
                    if len(previous):previous[-1].tail=(previous[-1].tail or '')+' '
                    else:previous.text=(previous.text or '')+' '
                    parent.remove(element);previous.append(element);joined+=1;continue
            previous=element
    after=re.sub(r'\s+','',words(tree))
    assert before==after, 'Source wording or punctuation changed'
    return E.tostring(tree,encoding='utf-8',xml_declaration=True),joined,spacers

def stylesheet(data):
    css=data.decode('utf8')
    def rule(m):
        selector,body=m.group(1),m.group(2)
        # A namespace statement can precede the first selector; it is not part
        # of that selector. Keep it while repairing the first owning rule too.
        prefix=''
        if selector.lstrip().startswith('@namespace ') and ';' in selector:
            prefix,selector=selector.split(';',1);prefix+=';'
        if re.fullmatch(r'\s*\.MsoNormal\d*\s*',selector):
            # Replace the converter's print-line geometry at its source owner.
            body=re.sub(r'(?:margin-(?:left|right|top|bottom)|text-indent|line-height)\s*:[^;}]*(?:;|$)','',body)
            body+='\n margin:0 0 .55em; text-indent:1.2em; line-height:inherit;\n'
        if selector.strip() in ['.calibre','.calibre1']:
            body=re.sub(r'font-size\s*:[^;}]*(?:;|$)','font-size:1em;',body)
        return prefix+selector+'{'+body+'}'
    return re.sub(r'([^{}]+)\{([^{}]*)\}',rule,css).encode()

def main():
    p=argparse.ArgumentParser();p.add_argument('source',type=Path);p.add_argument('output',type=Path);a=p.parse_args()
    assert a.source.resolve()!=a.output.resolve() and not a.output.exists(),'Never overwrite input/output'
    counts={'joined':0,'spacers':0,'documents':0}
    with zipfile.ZipFile(a.source) as z,zipfile.ZipFile(a.output,'w') as out:
        assert 'The Dark Arena_split_000.htm' in z.namelist(),'Not the inspected edition'
        for info in z.infolist():
            data=z.read(info.filename)
            if re.fullmatch(r'The Dark Arena_split_\d+\.htm',info.filename):
                data,j,s=repair(data);counts['joined']+=j;counts['spacers']+=s;counts['documents']+=1
            elif info.filename=='stylesheet.css':data=stylesheet(data)
            out.writestr(info,data)
    with zipfile.ZipFile(a.output) as z:assert z.testzip() is None
    print(json.dumps(dict(counts,sourceSHA256=hashlib.sha256(a.source.read_bytes()).hexdigest(),outputSHA256=hashlib.sha256(a.output.read_bytes()).hexdigest())))

if __name__=='__main__':main()
