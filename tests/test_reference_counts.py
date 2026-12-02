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
from tools.reference_counts import ASSET_PAGES, from_site, index_counts, publish, latest_revision


class ReferenceCountTests(unittest.TestCase):
    def test_latest_revision_uses_live_catalogue_without_waiting_for_history_publication(self):
        catalogue = {'version': 3, 'kind': 'rs3-dump-index', 'dumps': [
            {'commitSha': 'c' * 40, 'environment': 'beta', 'openRs2': {'id': 9}},
            {'commitSha': 'b' * 40, 'environment': 'live', 'openRs2': {'id': 8}},
            {'commitSha': 'a' * 40, 'openRs2': {'id': 7}},
        ]}
        with patch('tools.reference_counts.request', return_value=io.BytesIO(json.dumps(catalogue).encode())) as request:
            self.assertEqual(latest_revision(), 'b' * 40)
            request.assert_called_once_with('https://archive.rsprox.net/dumps/rs3/index.json', revalidate=True)
        catalogue['dumps'][1]['openRs2'].pop('id')
        with patch('tools.reference_counts.request', return_value=io.BytesIO(json.dumps(catalogue).encode())):
            with self.assertRaisesRegex(ValueError, 'OpenRS2 cache identity'):
                latest_revision()

    def test_reference_and_native_field_counts_match_original_builder(self):
        records = {page: {} for page in FILES}
        records['params'][4] = {'id': 4, 'name': 'reward', 'fields': [('type', 'obj')]}
        records['items'][2] = {'id': 2, 'name': 'sword', 'fields': [('name', 'Sword')]}
        records['items'][9] = {'id': 9, 'name': 'unused', 'fields': [('name', 'Unused')]}
        records['structs'][0] = {'id': 0, 'name': 'reward', 'fields': [('param', 'reward,sword'), ('param', 'reward,sword')]}
        records['enums'][1] = {'id': 1, 'name': 'rewards', 'fields': [('inputtype', 'obj'), ('outputtype', 'obj'), ('val', 'sword,sword')]}
        actual = index_counts(records, {})
        with tempfile.TemporaryDirectory() as directory, contextlib.redirect_stdout(io.StringIO()):
            browser = BrowserData(records)
            browser.build(Path(directory))
            for page, rows in actual.items():
                if page in ASSET_PAGES:
                    continue
                expected = json.loads((Path(directory) / 'data' / page / 'index.json').read_text())
                self.assertEqual({r['id']: r['refs'] for r in rows}, {r['id']: r['refs'] for r in expected}, page)
        self.assertEqual({r['id']: r['refs'] for r in actual['items']}, {2: 2, 9: 0})

    def test_sprite_counts_use_typed_graphics_and_deduplicate_config_sources(self):
        records = {page: {} for page in FILES}
        records['cursors'][3] = {'id': 3, 'name': 'use', 'fields': [('graphic', 'pointer')]}
        records['mapelements'][4] = {'id': 4, 'name': 'map_icon', 'fields': [('sprite', 'pointer'), ('mouseovergraphic', 'alternate'), ('flashsprite', 'pointer')]}
        records['items'][5] = {'id': 5, 'name': 'unrelated', 'fields': [('name', 'pointer'), ('cost', '700')]}
        rows = index_counts(records, {'graphic': {'pointer': 700, 'alternate': 701, 'unused': 702}})['sprites']
        self.assertEqual(rows, [
            {'id': 700, 'refs': 2, 'sources': [('cursors', 3), ('mapelements', 4)]},
            {'id': 701, 'refs': 1, 'sources': [('mapelements', 4)]},
            {'id': 702, 'refs': 0, 'sources': []},
        ])
        with tempfile.TemporaryDirectory() as directory:
            result = publish('a' * 40, {'sprites': rows}, directory)
            ref = result['snapshots']['a' * 40]['sprites']
            value = json.loads(gzip.decompress((Path(directory) / (ref['sha256'] + '.json.gz')).read_bytes()))
            self.assertEqual(value['counts'][700:703], [2, 1, 0])
            self.assertEqual(value['sources'], {'700': [['cursors', 3], ['mapelements', 4]], '701': [['mapelements', 4]]})

    def test_publication_preserves_sparse_ids_zero_counts_and_exact_revision(self):
        revision = 'a' * 40
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            result = publish(revision, {'items': [{'id': 0, 'refs': 0}, {'id': 5, 'refs': 3}],
                                        'item_params': [{'id': 'name', 'refs': 2}]}, output)
            for page, descriptor in result['snapshots'][revision].items():
                raw = (output / (descriptor['sha256'] + '.json.gz')).read_bytes()
                self.assertEqual(hashlib.sha256(raw).hexdigest(), descriptor['sha256'])
                value = json.loads(gzip.decompress(raw))
                self.assertEqual(value['revision'], revision)
                self.assertEqual(value['counts'], [0, 0, 0, 0, 0, 3] if page == 'items' else {'name': 2})
            publish('b' * 40, {'items': []}, output)
            self.assertEqual(len(json.loads((output / 'index.json').read_text())['snapshots']), 2)

    def test_audio_counts_respect_typed_domains_native_arrays_and_shared_recording_ids(self):
        records = {page: {} for page in FILES}
        def record(identifier, name, fields):
            return {'id': identifier, 'name': name, 'fields': fields}
        records['sequences'][1] = record(1, 'steps', [('sound0', 'wind,10,5,wind,echo')])
        records['npcs'][2] = record(2, 'noisy', [('bgsound', 'wind,wind,wind,wind,10')])
        records['scenery'][3] = record(3, 'tree', [('bgsound', 'wind,10'), ('randomsound', '5,9,10,echo,wind')])
        records['params'][0] = record(0, 'effect', [('type', 'synth'), ('default', 'null')])
        records['structs'][4] = record(4, 'reward', [('param', 'effect,wind'), ('name', 'echo')])
        records['enums'][1] = record(1, 'tracks', [('inputtype', 'int'), ('outputtype', 'midi'), ('val', '0,tune'), ('val', '1,tune')])
        records['enums'][2] = record(2, 'fanfares', [('inputtype', 'int'), ('outputtype', 'jingle'), ('val', '0,tune')])
        indexes = index_counts(records, {'sound': {'wind': 5, 'echo': 7, 'unused': 9, 'integer_only': 10}, 'midi': {'tune': 5}, 'jingle': {'tune': 5}})
        self.assertEqual({row['id']: row['refs'] for row in indexes['sounds']}, {5: 4, 7: 2, 9: 0, 10: 0})
        self.assertEqual(indexes['music'], [{'id': 5, 'refs': 2, 'sources': [('enums', 1), ('enums', 2)]}])
        self.assertEqual(indexes['jingles'], indexes['music'])
        with tempfile.TemporaryDirectory() as directory:
            result = publish('a' * 40, {page: indexes[page] for page in ('sounds', 'music', 'jingles')}, directory)
            for page, ref in result['snapshots']['a' * 40].items():
                value = json.loads(gzip.decompress((Path(directory) / (ref['sha256'] + '.json.gz')).read_bytes()))
                self.assertEqual(value['page'], page)
                self.assertEqual(value['counts'][5], 4 if page == 'sounds' else 2)
                self.assertIn('5', value['sources'])

    def test_site_import_reads_plain_and_compressed_indexes(self):
        with tempfile.TemporaryDirectory() as directory:
            data = Path(directory) / 'data'
            for page in ('items', 'params'):
                (data / page).mkdir(parents=True)
            (data / 'manifest.json').write_text(json.dumps({'revision': 'a' * 40, 'counts': {'items': 1, 'params': 0}}))
            (data / 'items' / 'index.json').write_text('[{"id":5,"refs":7}]')
            (data / 'params' / 'index.json.gz').write_bytes(gzip.compress(b'[]'))
            revision, indexes = from_site(directory)
            self.assertEqual(revision, 'a' * 40)
            self.assertEqual(indexes['items'], [{'id': 5, 'refs': 7}])
            self.assertEqual(indexes['params'], [])

    def test_invalid_counts_and_duplicate_ids_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            for rows in ([{'id': 1, 'refs': -1}], [{'id': 1, 'refs': None}],
                         [{'id': 1, 'refs': 0}, {'id': 1, 'refs': 1}]):
                with self.assertRaises(ValueError):
                    publish('a' * 40, {'items': rows}, directory)
