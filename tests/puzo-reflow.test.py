import importlib.util, pathlib, tempfile, unittest, zipfile
spec=importlib.util.spec_from_file_location('batch',pathlib.Path(__file__).parents[1]/'scripts/repair-puzo-reflow.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class ScopedReflow(unittest.TestCase):
 def fixture(self,path,word=True):
  doc='<html xmlns="http://www.w3.org/1999/xhtml"><head><meta name="generator" content="Microsoft Word 11"/></head><body><p class="MsoNormal">A long sentence that has been split in the middle of</p><p class="MsoNormal" id="target"><b>its words</b> for no good reason.</p>'+('<p class="MsoNormal">&#160;</p>'*101)+'</body></html>'
  if not word:doc=doc.replace('Microsoft Word 11','Publisher EPUB')
  with zipfile.ZipFile(path,'w') as z:
   z.writestr('damaged.htm',doc);z.writestr('stylesheet.css','.MsoNormal{margin-right:34pt;text-indent:1.5em}.calibre1{font-size:.70588em}')
   for n in ['clean.htm','nav.xhtml','toc.ncx','package.opf','cover.jpg']:z.writestr(n,b'Original bytes retained')
 def test_only_explicit_members_change(self):
  with tempfile.TemporaryDirectory() as d:
   source=pathlib.Path(d)/'source.epub';target=pathlib.Path(d)/'target.epub';self.fixture(source);before=m.digest(source)
   result=m.make_candidate(source,target,[(r'damaged\.htm','stylesheet.css')]);self.assertEqual((result['joined'],result['spacers']),(1,101));self.assertEqual(m.digest(source),before)
   self.assertEqual(set(result['changedMembers']),{'damaged.htm','stylesheet.css'})
   with zipfile.ZipFile(source) as a,zipfile.ZipFile(target) as b:
    for n in ['clean.htm','nav.xhtml','toc.ncx','package.opf','cover.jpg']:self.assertEqual(a.read(n),b.read(n))
   with self.assertRaises(AssertionError):m.make_candidate(source,target,[(r'damaged\.htm','stylesheet.css')])
 def test_unknown_conversion_fails_closed(self):
  with tempfile.TemporaryDirectory() as d:
   source=pathlib.Path(d)/'source.epub';target=pathlib.Path(d)/'target.epub';self.fixture(source,False)
   with self.assertRaises(AssertionError):m.make_candidate(source,target,[(r'damaged\.htm','stylesheet.css')])
 def test_css_only_does_not_reprocess_repaired_prose(self):
  with tempfile.TemporaryDirectory() as d:
   source=pathlib.Path(d)/'source.epub';target=pathlib.Path(d)/'target.epub';self.fixture(source)
   result=m.make_candidate(source,target,[(None,'stylesheet.css')])
   self.assertEqual(result['documents'],0);self.assertEqual(result['changedMembers'],['stylesheet.css'])
   with zipfile.ZipFile(source) as a,zipfile.ZipFile(target) as b:self.assertEqual(a.read('damaged.htm'),b.read('damaged.htm'))
if __name__=='__main__':unittest.main()
