import hashlib,importlib.util,json,os,pathlib,subprocess,tempfile,unittest,zipfile
from unittest.mock import patch
ROOT=pathlib.Path(__file__).parents[1]
spec=importlib.util.spec_from_file_location('layout',ROOT/'ops/pi/lib/epub-layout-check.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def fixture(path,word=True,fixed=False,mixed=False,special=False):
    css='@namespace h "http://www.w3.org/1999/xhtml";'+''.join('.MsoNormal'+str(i)+'{margin-right:36pt;line-height:1.2;text-indent:1.5em}' for i in range(25))+'.calibre{font-size:1.41667em}.calibre1{font-size:0.70588em}'
    pair='<p class="MsoNormal1">A long prose sentence split in the middle of</p><p class="MsoNormal2" id="anchor{}">its words with punctuation.</p>'+('<p class="MsoNormal3">&#160;</p>'*3)
    content='<html xmlns="http://www.w3.org/1999/xhtml"><head><meta content="Microsoft Word 11"/><link rel="stylesheet" href="style.css"/></head><body>'+''.join(pair.format(i) for i in range(60))+'</body></html>'
    if not word:content=content.replace('Microsoft Word 11','Normal Publisher').replace('MsoNormal','paragraph')
    with zipfile.ZipFile(path,'w') as z:
        z.writestr('OPS/text.xhtml',content);z.writestr('OPS/style.css',css if word else 'p{font-size:1em}')
        z.writestr('META-INF/container.xml','<container><rootfiles><rootfile full-path="OPS/package.opf"/></rootfiles></container>')
        z.writestr('OPS/package.opf','<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Fixture Book</dc:title><dc:creator>Fixture Author</dc:creator>'+('<meta property="rendition:layout">pre-paginated</meta>' if fixed else '')+('<dc:subject>Poetry</dc:subject>' if special else '')+'</metadata></package>')
        z.writestr('nav.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><body><a href="OPS/text.xhtml#anchor0">Chapter</a></body></html>')
        for n in ['toc.ncx','cover.jpg']:z.writestr(n,b'Unaffected original bytes')
        if mixed:z.writestr('OPS/publisher.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="style.css"/></head><body><p>'+('Normal prose. '*80)+'</p></body></html>')
class SafeImportLayout(unittest.TestCase):
    def test_installer_only_hooks_incremental_and_existing_status(self):
        spec=importlib.util.spec_from_file_location('installer',ROOT/'scripts/install-import-reflow.py');installer=importlib.util.module_from_spec(spec);spec.loader.exec_module(installer)
        current=(ROOT/'ops/pi/lib/rr-catalog-rebuild.sh').read_text()
        prefix='  READING_ROOM_IMPORT_REFLOW=1 READING_ROOM_REFLOW_BACKUPS="$DATA/import-originals" '+chr(92)+'\n    node'
        old=current.replace(prefix,'  node',1)
        old='\n'.join(line for line in old.splitlines() if not line.startswith('formatting_note='))+'\n';old=old.replace('${formatting_note:+ $formatting_note}','')
        self.assertEqual(installer.patch_runner(old),current)
        with self.assertRaises(ValueError):installer.patch_runner(current)
    def test_repair_backup_integrity_and_repeat_noop(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d);(p/'imports').mkdir();book=p/'imports/a.epub';fixture(book);original=book.read_bytes()
            r=m.check('Lfixture',book,p/'backups');self.assertEqual(r['status'],'repaired');self.assertEqual((r['joined'],r['spacers']),(60,180));self.assertEqual(pathlib.Path(r['backup']).read_bytes(),original)
            with zipfile.ZipFile(pathlib.Path(r['backup'])) as a,zipfile.ZipFile(book) as b:
                for n in ['nav.xhtml','toc.ncx','cover.jpg','OPS/package.opf']:self.assertEqual(a.read(n),b.read(n))
            new=m.digest(book);self.assertEqual(m.check('Lfixture',book,p/'backups')['status'],'clean');self.assertEqual(m.digest(book),new)
    def test_normal_fixed_and_mixed_are_not_rewritten(self):
        for options,status in [({'word':False},'clean'),({'fixed':True},'review'),({'mixed':True},'review'),({'special':True},'review')]:
            with self.subTest(options=options),tempfile.TemporaryDirectory() as d:
                p=pathlib.Path(d);book=p/'a.epub';fixture(book,**options);before=m.digest(book)
                self.assertEqual(m.check('Ltest',book,p.parent/'unused-backups',apply=False)['status'],status);self.assertEqual(m.digest(book),before)
    def test_validation_failure_keeps_original(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d);(p/'imports').mkdir();book=p/'imports/a.epub';fixture(book);before=m.digest(book)
            with patch.object(m,'validate',side_effect=ValueError('test rejection')):
                r=m.batch({'Ltest':str(book)},p/'backups')
            self.assertEqual(r['Ltest']['status'],'review');self.assertEqual(m.digest(book),before)
    def test_receipt_failure_rolls_back_replacement(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d);(p/'imports').mkdir();book=p/'imports/a.epub';fixture(book);before=m.digest(book)
            with patch.object(pathlib.Path,'write_text',side_effect=OSError('simulated receipt failure')):r=m.batch({'Ltest':str(book)},p/'backups')
            self.assertEqual(r['Ltest']['status'],'review');self.assertEqual(m.digest(book),before)
    def test_bad_archive_does_not_block_next_book(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d);a=p/'bad.epub';a.write_bytes(b'broken');b=p/'good.epub';fixture(b,word=False)
            r=m.batch({'Lbad':str(a),'Lgood':str(b)},p/'backups');self.assertEqual(r['Lbad']['status'],'review');self.assertEqual(r['Lgood']['status'],'clean')
    def test_size_entity_and_duplicate_guards(self):
        with self.assertRaises(ValueError):m.xml(b'<!DOCTYPE x [<!ENTITY xx "bad">]><x/>')
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'bad.epub'
            with zipfile.ZipFile(p,'w') as z:z.writestr('a','one');z.writestr('a','two')
            self.assertEqual(m.batch({'Lbad':str(p)},pathlib.Path(d)/'backups')['Lbad']['status'],'review')
    def test_scanner_new_only_opt_in_status_and_timestamp(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d);(p/'imports').mkdir();book=p/'imports/a.epub';fixture(book);before=m.digest(book)
            catalog=p/'catalog.json';catalog.write_text(json.dumps([{'id':'Lexisting','title':'Keep title'}]));(p/'manifest.json').write_text(json.dumps([{'ID':'Lnew','Path':'Books/New Imports/test.epub','ModTime':'old'},{'ID':'Lexisting','Path':'Books/Existing.epub'}]));(p/'local-files.json').write_text(json.dumps({'Lnew':str(book),'Lexisting':str(book)}))
            command=['node',str(ROOT/'ops/pi/lib/drive-scan.mjs'),str(catalog),str(p/'manifest.json'),str(p/'next.json'),str(p/'summary.json')]
            subprocess.run(command,check=True,capture_output=True);self.assertEqual(m.digest(book),before)
            env={**os.environ,'READING_ROOM_IMPORT_REFLOW':'1','READING_ROOM_REFLOW_BACKUPS':str(p/'backups')};subprocess.run(command,env=env,check=True,capture_output=True)
            summary=json.loads((p/'summary.json').read_text());self.assertEqual(summary['formatting']['repaired'],1)
            self.assertEqual(len(list((p/'backups/reports').glob('*.json'))),1)
            rows=json.loads((p/'next.json').read_text());self.assertEqual(rows[0],{'id':'Lexisting','title':'Keep title'});self.assertNotEqual(rows[1]['modified'],'old')
            catalog.write_text(json.dumps(rows));after=m.digest(book);subprocess.run(command,env=env,check=True,capture_output=True)
            self.assertEqual(m.digest(book),after);self.assertEqual(json.loads((p/'summary.json').read_text())['formatting']['checked'],0)
if __name__=='__main__':unittest.main()
