import importlib.util, pathlib, unittest
from lxml import etree as E
spec=importlib.util.spec_from_file_location('repair',pathlib.Path(__file__).parents[1]/'scripts/repair-dark-arena-epub.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Reflow(unittest.TestCase):
 def test_continuation_keeps_words_and_anchors(self):
  data=b'<html xmlns="http://www.w3.org/1999/xhtml"><body><p class="MsoNormal">A long prose sentence that was broken in the middle of</p><p id="saved" class="MsoNormal2"><b>its words</b> by a converter.</p><p>Next sentence.</p><p> </p></body></html>'
  out,joined,spacers=m.repair(data);root=E.fromstring(out)
  self.assertEqual(joined,1);self.assertEqual(spacers,1);self.assertEqual(len(root.findall('.//{*}p')),2)
  self.assertIsNotNone(root.find('.//*[@id="saved"]'));self.assertEqual(''.join(root.find('.//{*}b').itertext()),'its words')
 def test_finished_paragraphs_and_images_not_joined_or_removed(self):
  data=b'<html xmlns="http://www.w3.org/1999/xhtml"><body><p>A complete sentence of quite sufficient length.</p><p>another paragraph.</p><p><img src="a.jpg"/></p></body></html>'
  out,j,s=m.repair(data);self.assertEqual((j,s),(0,0));self.assertIn(b'a.jpg',out)
 def test_owning_word_rules_not_extra_override(self):
  css=m.stylesheet(b'.MsoNormal2{margin-right:35pt; text-indent:1.5em;line-height:1.2}.calibre1{font-size:.70588em}.picture{width:50px}')
  self.assertNotIn(b'35pt',css);self.assertIn(b'font-size:1em',css);self.assertIn(b'.picture{width:50px}',css)
 def test_namespace_does_not_hide_first_rule(self):
  css=m.stylesheet(b'@namespace h "http://www.w3.org/1999/xhtml";\n.MsoNormal{margin-right:36pt;line-height:1.2}')
  self.assertIn(b'@namespace h "http://www.w3.org/1999/xhtml";',css)
  self.assertNotIn(b'36pt',css);self.assertIn(b'margin:0 0 .55em',css)
if __name__=='__main__':unittest.main()
