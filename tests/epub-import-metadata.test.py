import hashlib, importlib.util, json, os, pathlib, subprocess, tempfile, unittest, zipfile

ROOT=pathlib.Path(__file__).parents[1]
spec=importlib.util.spec_from_file_location('epub_metadata', ROOT/'ops/pi/lib/epub-import-metadata.py')
meta=importlib.util.module_from_spec(spec);spec.loader.exec_module(meta)
spec2=importlib.util.spec_from_file_location('installer',ROOT/'scripts/install-restored-import-fix.py')
installer=importlib.util.module_from_spec(spec2);spec2.loader.exec_module(installer)

def epub(path,title='Mario Puzo - 1978 - Fools Die',author='Puzo, Mario, 1920-1999'):
    with zipfile.ZipFile(path,'w') as z:
        z.writestr('META-INF/container.xml','<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>')
        z.writestr('OPS/book.opf',f'<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>{title}</dc:title><dc:creator>{author}</dc:creator></metadata></package>')

class EmbeddedImports(unittest.TestCase):
    def test_real_metadata_cleans_author_and_converter_prefix(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'bad filename.epub';epub(p)
            before=hashlib.sha256(p.read_bytes()).hexdigest()
            self.assertEqual(meta.metadata(p),{'title':'Fools Die','author':'Mario Puzo'})
            self.assertEqual(before,hashlib.sha256(p.read_bytes()).hexdigest())

    def test_broken_archive_is_a_per_book_fallback(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'broken.epub';p.write_bytes(b'not a zip')
            result=meta.batch({'one':str(p)})
            self.assertEqual(result['metadata'],{});self.assertIn('one',result['errors'])

    def test_scanner_uses_metadata_and_retains_existing_edits(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d);book=p/'source.epub';epub(book)
            old=[{'id':'existing','title':'My saved title','author':'My saved author'}]
            (p/'catalog.json').write_text(json.dumps(old))
            (p/'manifest.json').write_text(json.dumps([{'ID':'Lnew','Path':'Books/New Imports/nonsense.epub'},{'ID':'existing','Path':'Books/Existing.epub'},{'ID':'Lbad','Path':'Books/Bad - A Title.epub'}]))
            (p/'local-files.json').write_text(json.dumps({'Lnew':str(book),'existing':str(book)}))
            subprocess.run(['node',str(ROOT/'ops/pi/lib/drive-scan.mjs'),str(p/'catalog.json'),str(p/'manifest.json'),str(p/'next.json'),str(p/'summary.json')],check=True,capture_output=True)
            rows=json.loads((p/'next.json').read_text());self.assertEqual(rows[0],old[0])
            self.assertEqual((rows[1]['title'],rows[1]['author'],rows[1]['url']),('Fools Die','Mario Puzo','/api/book/Lnew'))
            self.assertFalse(rows[1]['incomplete']);self.assertEqual(len(rows),3)
            self.assertEqual(json.loads((p/'summary.json').read_text())['added'],2)

    def test_cover_hook_uses_active_paths(self):
        hook=installer.repair_hook('prefix\n'+installer.OLD_HOOK+'\nsuffix')
        self.assertNotIn('/opt/reading-room',hook)
        self.assertIn('READING_ROOM_LOCAL_MAP="$LOCALMAP"',hook)
        self.assertIn('READING_ROOM_CATALOG="$CATALOG"',hook)
        subprocess.run(['bash','-n'],input=hook,text=True,check=True)
        with self.assertRaises(ValueError):installer.repair_hook('unknown script')

if __name__=='__main__':unittest.main()
