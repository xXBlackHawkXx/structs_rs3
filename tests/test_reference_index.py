import contextlib
import gzip
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from builder.build import BrowserData, FILES
from tools.reference_index import publish, source_pages


class ReferenceIndexTests(unittest.TestCase):
    def test_large_parameter_uses_are_paged_without_losing_the_reference_list(self):
        uses = [{'key': i, 'raw': str(i), 'type': 'int'} for i in range(501)]
        refs = [{'type': 'items', 'id': 1, 'text': 'first'}]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            index = publish('a' * 40, [('params', [(3, {'references': refs, 'uses': uses})])], root)
            def read(ref):
                return json.loads(gzip.decompress((root / (ref['sha256'] + '.json.gz')).read_bytes()))
            relation = read(index['snapshots']['a' * 40]['params']['blocks'][0]['data'])['entries']['3']
            self.assertEqual(relation['references'], refs)
            self.assertEqual(len(relation['uses']), 250)
            self.assertEqual(relation['usesPaging']['storage'], 'reference-index')
            paging = relation['usesPaging']
            self.assertEqual(relation['uses'] + read(paging['pages'][1])['rows'] + read(paging['pages'][2])['rows'], uses)

    def test_reference_results_and_parameter_uses_match_the_full_parser(self):
        records = {page: {} for page in FILES}
        def record(identifier, name, fields=()):
            return {'id': identifier, 'name': name, 'fields': list(fields)}
        records['params'][4] = record(4, 'reward', [('type', 'obj')])
        records['items'][0] = record(0, 'sword', [('name', 'Sword')])
        records['items'][5] = record(5, 'unused')
        records['structs'][1] = record(1, 'rewards', [('param', 'reward,sword'), ('param', 'reward,sword')])
        records['enums'][2] = record(2, 'weapons', [('inputtype', 'obj'), ('outputtype', 'obj'), ('val', 'sword,sword')])
        records['npcs'][3] = record(3, 'literal', [('name', 'sword')])
        with tempfile.TemporaryDirectory() as directory, contextlib.redirect_stdout(io.StringIO()):
            root = Path(directory)
            BrowserData(records).build(root / 'site')
            with patch('tools.reference_index.load_records', return_value=(records, {})):
                catalogue = publish('a' * 40, source_pages('a' * 40), root / 'references')
            for page, descriptor in catalogue['snapshots']['a' * 40].items():
                actual = {}
                for block in descriptor['blocks']:
                    ref = block['data']
                    compressed = (root / 'references' / (ref['sha256'] + '.json.gz')).read_bytes()
                    self.assertEqual(hashlib.sha256(compressed).hexdigest(), ref['sha256'])
                    value = json.loads(gzip.decompress(compressed))
                    self.assertEqual((value['revision'], value['page']), ('a' * 40, page))
                    actual.update(value['entries'])
                for chunk in (root / 'site/data' / page).glob('[0-9]*.json'):
                    for identifier, original in json.loads(chunk.read_text()).items():
                        expected = {key: original.get(key, []) for key in ('references', 'uses')}
                        result = actual.get(identifier, {'references': [], 'uses': [], 'complete': True})
                        self.assertEqual(result, expected | {'complete': True}, (page, identifier))
                        self.assertEqual(set(result), {'references', 'uses', 'complete'})
            self.assertIn('item_params', catalogue['snapshots']['a' * 40])

    def test_native_field_references_deduplicate_sources_and_preserve_field_names(self):
        records = {page: {} for page in FILES}
        records['items'] = {
            2: {'id': 2, 'name': 'first', 'fields': [('cost', '5'), ('cost', '10')]},
            4: {'id': 4, 'name': 'second', 'fields': [('cost', '20')]},
        }
        with tempfile.TemporaryDirectory() as directory, patch('tools.reference_index.load_records', return_value=(records, {})):
            root = Path(directory)
            catalogue = publish('a' * 40, source_pages('a' * 40), root)
            block = catalogue['snapshots']['a' * 40]['item_params']['blocks'][0]
            self.assertEqual((block['first'], block['last']), ('cost', 'cost'))
            ref = block['data']
            relation = json.loads(gzip.decompress((root / (ref['sha256'] + '.json.gz')).read_bytes()))['entries']['cost']
            self.assertEqual(relation['references'], [{'type': 'items', 'id': 2, 'text': 'first'},
                                                     {'type': 'items', 'id': 4, 'text': 'second'}])

    def test_blocks_preserve_sparse_ids_and_snapshot_identity(self):
        relation = {'references': [{'type': 'items', 'id': 0, 'text': 'sword'}], 'uses': []}
        with tempfile.TemporaryDirectory() as directory, patch('tools.prepare_views.BLOCK_BYTES', 1):
            root = Path(directory)
            catalogue = publish('a' * 40, [('structs', [(0, relation), (5, {}), (1025, relation)])], root)
            blocks = catalogue['snapshots']['a' * 40]['structs']['blocks']
            self.assertEqual([(block['first'], block['last']) for block in blocks], [(0, 0), (1025, 1025)])
            publish('b' * 40, [('structs', [])], root)
            self.assertEqual(len(json.loads((root / 'index.json').read_text())['snapshots']), 2)
            with self.assertRaises(ValueError):
                publish('a' * 40, [('structs', [(1, relation), (1, relation)])], root)
            with self.assertRaises(ValueError):
                publish('master', [], root)
