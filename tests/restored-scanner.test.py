import importlib.util, pathlib, subprocess, tempfile, unittest

path = pathlib.Path(__file__).parents[1] / 'scripts/repair-restored-scanner.py'
spec = importlib.util.spec_from_file_location('repair', path); repair = importlib.util.module_from_spec(spec); spec.loader.exec_module(repair)

class ScannerReleaseTests(unittest.TestCase):
    def test_both_version_pins_follow_active_service(self):
        for key in ['CATALOG', 'TARGET']:
            for version in ['229', '232', '999']:
                text = repair.patched(f'{key}="/home/person/app-restore/releases/home-books-v{version}/site/catalog.json"\n', key)
                self.assertNotIn('home-books-v' + version, text)
                self.assertIn(key + '="$LIVE_RELEASE/site/catalog.json"', text)
                subprocess.run(['bash', '-n'], input=text, text=True, check=True)

    def test_unknown_layout_fails_without_rewriting(self):
        with self.assertRaises(ValueError): repair.patched('CATALOG=/unrelated/catalog.json\n', 'CATALOG')

    def test_actual_destination_and_unavailable_service(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp); live = root/'app-restore/releases/home-books-v233'
            (live/'site').mkdir(parents=True); (live/'site/catalog.json').write_text('[]')
            bindir = root/'bin'; bindir.mkdir(); fake = bindir/'systemctl'
            fake.write_text('#!/bin/sh\nprintf "%s\\n" "$SCANNER_TEST_LIVE"\n'); fake.chmod(0o755)
            import os
            env = dict(os.environ, HOME=str(root), PATH=str(bindir)+':'+os.environ['PATH'], SCANNER_TEST_LIVE=str(live))
            text = repair.patched('TARGET=/home/person/app-restore/releases/home-books-v229/site/catalog.json\n', 'TARGET') + '\nprintf "%s" "$TARGET"\n'
            result = subprocess.run(['sh', '-c', text], env=env, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0); self.assertEqual(result.stdout, str(live/'site/catalog.json'))
            env['SCANNER_TEST_LIVE'] = '/tmp/unrelated'
            self.assertNotEqual(subprocess.run(['sh', '-c', text], env=env, capture_output=True).returncode, 0)

if __name__ == '__main__': unittest.main()
