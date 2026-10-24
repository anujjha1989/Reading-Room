"""Shared repair for the inspected Word11 print-line conversion family."""
import re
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
                if element.get('id') or element.xpath('.//*[@id]'):
                    element.tag='{'+X+'}span';element.attrib.pop('class',None)
                else:parent.remove(element)
                spacers+=1;previous=None;continue
            if previous is not None and text:
                last=''.join(previous.itertext()).strip()
                continuation=(len(last)>35 and not re.search(r'[.!?…:;][\"”’\x27)]?$',last) and re.match(r'^[a-z]',text))
                if continuation:
                    element.tag='{'+X+'}span';element.attrib.pop('class',None)
                    if len(previous):previous[-1].tail=(previous[-1].tail or '')+' '
                    else:previous.text=(previous.text or '')+' '
                    parent.remove(element);previous.append(element);joined+=1;continue
            previous=element
    assert before==re.sub(r'\s+','',words(tree)), 'Source wording or punctuation changed'
    return E.tostring(tree,encoding='utf-8',xml_declaration=True),joined,spacers

def stylesheet(data):
    def rule(m):
        selector,body=m.group(1),m.group(2);prefix=''
        if selector.lstrip().startswith('@namespace ') and ';' in selector:
            prefix,selector=selector.split(';',1);prefix+=';'
        if re.fullmatch(r'\s*\.MsoNormal\d*\s*',selector):
            body=re.sub(r'(?:margin-(?:left|right|top|bottom)|text-indent|line-height)\s*:[^;}]*(?:;|$)','',body)
            body+='\n margin:0 0 .55em; text-indent:1.2em; line-height:inherit;\n'
        if selector.strip() in ['.calibre','.calibre1']:
            body=re.sub(r'font-size\s*:[^;}]*(?:;|$)','font-size:1em;',body)
        return prefix+selector+'{'+body+'}'
    return re.sub(r'([^{}]+)\{([^{}]*)\}',rule,data.decode('utf8')).encode()
