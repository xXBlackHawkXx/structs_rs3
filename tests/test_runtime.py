import json
from functools import partial
from http.server import ThreadingHTTPServer
import tempfile
from threading import Thread
import unittest
from urllib.error import HTTPError
from urllib.request import urlopen
from pathlib import Path
from unittest.mock import patch

from runtime.browser import Session
from builder.build import BrowserData, FILES
from tools.package_runtime import package
from tools.serve import ViewerHandler


class RuntimeParserTests(unittest.TestCase):
    def test_module_mime_type_is_independent_of_windows_file_associations(self):
        handler = object.__new__(ViewerHandler)
        self.assertEqual(handler.guess_type('runtime-sources.mjs'), 'text/javascript')

    def test_server_does_not_cache_missing_files_during_rebuild(self):
        with tempfile.TemporaryDirectory() as directory:
            server = ThreadingHTTPServer(('127.0.0.1', 0), partial(ViewerHandler, directory=directory))
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                url = f'http://127.0.0.1:{server.server_port}/listing.json.gz'
                with self.assertRaises(HTTPError) as missing:
                    urlopen(url, timeout=5)
                with missing.exception as response:
                    self.assertEqual(response.code, 404)
                    self.assertEqual(response.headers['Cache-Control'], 'no-store')
                (Path(directory) / 'listing.json.gz').write_bytes(b'published')
                with urlopen(url, timeout=5) as response:
                    self.assertEqual(response.read(), b'published')
                    self.assertIsNone(response.headers['Cache-Control'])
            finally:
                server.shutdown()
                server.server_close()
                thread.join()

    def session(self):
        session = Session()
        session.ingest('params', '// 23\n[levelrequire]\ntype=int\n', True)
        session.ingest('items', '// 231\n[snape_grass]\nname=Snape grass\nparam=levelrequire,34\n', True)
        return session

    def test_current_values_use_existing_typed_parser(self):
        session = self.session()
        data = json.loads(session.query('detail', 'items', 231))['data']
        self.assertEqual(data['rows'][1]['param'], 23)
        self.assertEqual(data['rows'][1]['parsed'], [{'text': '34'}])
        self.assertTrue(data['referencesPending'])

    def test_dependencies_request_exact_collection(self):
        session = self.session()
        session.ingest('structs', '// 1\n[test]\nparam=pet,familiar\n', True)
        session.ingest('params', '// 2\n[pet]\ntype=npc\n', True)
        self.assertEqual(json.loads(session.query('detail', 'structs', 1)), {'need': 'npcs'})
        session.ingest('npcs', '// 9\n[familiar]\nname=Familiar\n', True)
        target = json.loads(session.query('detail', 'structs', 1))['data']['rows'][0]['parsed'][0]
        self.assertEqual(target, {'type': 'npcs', 'id': 9, 'text': 'familiar'})

    def test_references_include_all_loaded_collections_without_stale_results(self):
        session = self.session()
        for page in FILES:
            if page not in session.loaded:
                session.ingest(page, '', True)
        for _ in range(2):
            refs = json.loads(session.query('references', 'params', 23))['data']
            self.assertEqual(refs['references'], [{'type': 'items', 'id': 231, 'text': 'snape_grass'}])
            self.assertEqual(len(refs['uses']), 1)

    def test_sparse_chunk_and_failed_stream_can_be_retried(self):
        session = self.session()
        self.assertEqual(list(json.loads(session.query('chunk', 'items', 1))['data']), ['231'])
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            session.ingest('items', '// 231\n[duplicate]\n')
        session.discard('items')
        session.ingest('items', '// 231\n[replacement]\n', True)
        self.assertEqual(session.index('items')[0]['name'], 'replacement')

    def test_reference_parts_do_not_load_unrelated_collections_or_rescan(self):
        session = self.session()
        result = session.reference_part('params', 23, 'items')
        self.assertEqual(len(result['references']), 1)
        self.assertEqual(result['candidates'], 1)
        scans = session.reference_scans
        self.assertEqual(session.reference_part('params', 23, 'items'), result)
        self.assertEqual(session.reference_scans, scans)
        self.assertNotIn('npcs', session.loaded)

    def test_large_enum_parses_only_candidate_fields_but_keeps_type_context(self):
        session = self.session()
        session.ingest('enums', '// 9\n[large_enum]\ninputtype=int\noutputtype=obj\n' +
                       '\n'.join(f'val={n},99999' for n in range(10000)) + '\nval=12345,00231\n', True)
        browser = session.get_browser()
        parsed_counts = []
        original = browser.rows
        def counted(page, record, collect=True):
            parsed_counts.append(len(record['fields']))
            return original(page, record, collect)
        browser.rows = counted
        result = session.reference_part('items', 231, 'enums')
        self.assertEqual(result['references'], [{'type':'enums', 'id':9, 'text':'large_enum'}])
        self.assertLess(max(parsed_counts), 10)

    def test_incremental_load_keeps_browser_and_extends_name_lookups(self):
        session = self.session()
        browser = session.get_browser()
        session.ingest('npcs', '// 3\n[dragon]\nname=Dragon\n', True)
        self.assertIs(session.get_browser(), browser)
        self.assertEqual(browser.names['npcs']['dragon'], 3)

    def test_counts_do_not_parse_typed_values_or_load_dependencies(self):
        session = Session()
        session.ingest('items', '// 3\n[first]\nname=First\nmodel=missing\nparam=missing,99\n// 10\n[second]\nname=Second\n', True)
        self.assertEqual(json.loads(session.query('count', 'items'))['data'], 2)
        self.assertEqual(json.loads(session.query('count', 'item_params'))['data'], 2)
        self.assertIsNone(session.browser)
        self.assertEqual(session.loaded, {'items'})

    def test_filtered_references_match_full_parser_across_typed_relationships(self):
        session = self.session()
        fixtures = {
            'params': '// 24\n[reward]\ntype=obj\ndefault=snape_grass\n',
            'structs': '// 1\n[reward_config]\nparam=reward,snape_grass\n',
            'enums': '// 2\n[rewards]\ninputtype=obj\noutputtype=struct\nval=00231,reward_config\n',
            'dbtables': '// 3\n[table_rewards]\ncolumn=col0,obj,string\n',
            'dbrows': '// 4\n[row_reward]\ntable=table_rewards\ndata=col0,snape_grass,"231"\n',
            'invs': '// 5\n[stock]\nstock1=snape_grass,5\n',
            'npcs': '// 6\n[merchant]\nname=snape_grass\n',
        }
        for page, text in fixtures.items():
            session.ingest(page, text, True)
        for page in FILES:
            if page not in session.loaded:
                session.ingest(page, '', True)
        browser = BrowserData(session.records)
        for page in FILES:
            for record in session.records[page].values():
                browser.rows(page, record)
        for page, identifier in [('items', 231), ('params', 23), ('params', 24),
                                  ('structs', 1), ('dbtables', 3)]:
            with self.subTest(page=page, identifier=identifier):
                result = session.references(page, identifier)
                actual = {(ref['type'], ref['id']) for ref in result['references']}
                self.assertEqual(actual, browser.refs[page, identifier])
        for page in ('items', 'params', 'structs', 'enums', 'item_params'):
            result = session.reference_counts(page)
            if page == 'item_params':
                expected = {'name': 1}
            else:
                expected = {number: len(browser.refs.get((page, number), ())) for number in session.records[page]}
            self.assertEqual(result['counts'], expected, page)

    def test_packaging_has_parser_code_and_no_cache_data(self):
        with tempfile.TemporaryDirectory() as directory:
            output = package(Path(directory) / 'site', Path(directory) / 'missing-metadata')
            self.assertTrue((output / 'runtime' / 'builder' / 'build.py').exists())
            self.assertIn('true', (output / 'runtime-enabled.js').read_text())
            self.assertFalse((output / 'data').exists())
            source = (output / 'runtime' / 'builder' / 'build.py').read_text()
            self.assertNotIn('def download_file', source)
            self.assertNotIn('import urllib', source)
            # Listing/seek metadata is shipped, while definitions stay upstream.
            self.assertFalse(any(p.name.startswith('dump.') for p in output.rglob('*')))
            self.assertFalse((output / 'prepared-views').exists())

    def test_packaging_uses_generated_metadata_and_removes_stale_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            frontend = root / 'frontend'; frontend.mkdir()
            (frontend / 'index.html').write_text('<html>Viewer</html>')
            (frontend / 'images').mkdir()
            (frontend / 'images' / 'example.png').write_bytes(b'image')
            # Old source locations are ignored even if an older command writes them.
            for name in ('config-index', 'reference-counts', 'reference-index', 'prepared-views', 'changes'):
                (frontend / name).mkdir()
                (frontend / name / 'legacy.json').write_text('{}')
            (frontend / 'runtime-counts.json').write_text('{"legacy":true}')
            metadata = root / 'metadata'; metadata.mkdir()
            for name in ('config-index', 'reference-counts', 'reference-index', 'prepared-views', 'changes'):
                (metadata / name).mkdir()
                (metadata / name / 'index.json').write_text('{"current":true}')
            (metadata / 'runtime-counts.json').write_text('{"version":1}')
            with patch('tools.package_runtime.FRONTEND', frontend):
                output = package(root / 'site', metadata)
                for name in ('config-index', 'reference-counts', 'reference-index', 'prepared-views', 'changes'):
                    self.assertEqual((output / name / 'index.json').read_text(), '{"current":true}')
                    self.assertFalse((output / name / 'legacy.json').exists())
                self.assertTrue((output / 'prepared-views').exists())
                self.assertEqual((output / 'runtime-counts.json').read_text(), '{"version":1}')
                self.assertEqual((output / 'images' / 'example.png').read_bytes(), b'image')
                # Repackaging drops obsolete metadata and unused prepared views.
                (output / 'prepared-views' / 'old.json').write_text('{}')
                package(output, root / 'missing-metadata')
                for name in ('config-index', 'reference-counts', 'reference-index', 'prepared-views', 'changes', 'runtime-counts.json'):
                    self.assertFalse((output / name).exists())
