#!/usr/bin/env python3
"""Read bounded embedded EPUB metadata; never extract or modify source books."""
import json, posixpath, re, sys, zipfile
import xml.etree.ElementTree as ET
from urllib.parse import unquote

def xml_member(archive, name, limit):
    info = archive.getinfo(name)
    if info.file_size > limit: raise ValueError('metadata exceeds safe size')
    data = archive.read(name)
    if b'<!ENTITY' in data.upper(): raise ValueError('XML entities not allowed')
    return ET.fromstring(data)

def person(value):
    value = re.sub(r'\s+', ' ', value or '').strip()
    value = re.sub(r',?\s*\d{4}\s*[-–]\s*(?:\d{4})?\s*$', '', value).strip(' ,')
    parts = value.split(', ', 1)
    return ' '.join(reversed(parts)) if len(parts) == 2 else value

def metadata(path):
    with zipfile.ZipFile(path) as archive:
        root = xml_member(archive, 'META-INF/container.xml', 131072)
        opf = root.find('.//{*}rootfile').get('full-path')
        opf = posixpath.normpath(unquote(opf))
        if opf.startswith(('/', '../')): raise ValueError('unsafe package path')
        package = xml_member(archive, opf, 2 * 1024 * 1024)
        md = package.find('{*}metadata')
        if md is None: raise ValueError('missing EPUB metadata')
        clean = lambda t: re.sub(r'\s+', ' ', ''.join(t.itertext())).strip()
        title = next((clean(t) for t in md.findall('{http://purl.org/dc/elements/1.1/}title') if clean(t)), '')
        names = list(dict.fromkeys(person(clean(t)) for t in md.findall('{http://purl.org/dc/elements/1.1/}creator') if clean(t)))
        author = '; '.join(names)
        # Some converted files put author/year prefixes in dc:title itself.
        for name in names:
            title = re.sub(r'^' + re.escape(name) + r'\s+[-–—]\s+(?:\d{4}\s+[-–—]\s+)?', '', title, flags=re.I)
        if title.casefold() in ('unknown', 'untitled', 'title'): title = ''
        if author.casefold() in ('unknown', 'unknown author', 'author unknown'): author = ''
        return {k: v for k, v in {'title': title, 'author': author}.items() if v}

def batch(paths):
    result = {}; errors = {}
    for book_id, path in paths.items():
        try: result[book_id] = metadata(path)
        except Exception as error: errors[book_id] = str(error)[:160]
    return {'metadata': result, 'errors': errors}

if __name__ == '__main__':
    json.dump(batch(json.load(sys.stdin)), sys.stdout, ensure_ascii=False)
