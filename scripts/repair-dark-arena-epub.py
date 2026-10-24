#!/usr/bin/env python3
"""Repair the supplied Word/OCR Dark Arena edition, not the app renderer."""
import argparse, hashlib, importlib.util, json, re, zipfile
from pathlib import Path
spec=importlib.util.spec_from_file_location('word_reflow',Path(__file__).parents[1]/'ops/pi/lib/epub-word-reflow.py')
core=importlib.util.module_from_spec(spec);spec.loader.exec_module(core)
repair,stylesheet,words=core.repair,core.stylesheet,core.words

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
