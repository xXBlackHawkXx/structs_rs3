import gzip
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from builder.build import FILES, parse_dump
from runtime.browser import Session
from tools.config_index import database_chunks, publish, record_ranges, search_blocks


class ConfigIndexTests(unittest.TestCase):
    def test_offsets_are_utf8_byte_positions_and_preserve_sparse_ids(self):
        raw = '\ufeff// 0\r\n[first]\r\nname=Café\r\n// 1025\n[last]\nvalue=7\n'.encode()
        records = record_ranges(raw)
        self.assertEqual(set(records), {0, 1025})
        for identifier, (offset, length, digest) in records.items():
            value = raw[offset:offset + length]
            self.assertEqual(hashlib.sha256(value).hexdigest(), digest)
            self.assertEqual(list(parse_dump(value.decode().splitlines()))[0]['id'], identifier)
        with self.assertRaises(ValueError):
            record_ranges(b'// 1\n[a]\n// 1\n[b]\n')

    def test_publication_contains_listing_and_seek_metadata_without_definitions(self):
        session = Session()
        raw = b'// 0\n[first]\nvalue=7\n// 1025\n[last]\nvalue=9\n'
        session.ingest('sequences', raw.decode(), True)
        session.loaded.update(FILES)
        with tempfile.TemporaryDirectory() as directory:
            result = publish('a' * 40, session, {'sequences': raw}, directory)
            entry = result['snapshots']['a' * 40]['sequences']
            self.assertEqual(set(entry['blocks']), {0, 1})
            self.assertEqual(entry['source']['bytes'], len(raw))
            ref = entry['index']
            rows = json.loads(gzip.decompress((Path(directory) / (ref['sha256'] + '.json.gz')).read_bytes()))['rows']
            self.assertEqual([r['id'] for r in rows], [0, 1025])
            self.assertFalse(any('fields' in row or 'source' in row for row in rows))
            search = [record for ref in entry['search'] for record in
                      json.loads(gzip.decompress((Path(directory) / (ref['sha256'] + '.json.gz')).read_bytes()))['records']]
            self.assertEqual(search, list(session.records['sequences'].values()))

    def test_search_blocks_bound_sparse_records_and_preserve_repeated_raw_fields(self):
        records = {i * 1024: {'id': i * 1024, 'name': f'entry_{i}',
                             'fields': [['param', 'reward,"Café, coins"'], ['value', '0'], ['value', '-7']]}
                   for i in range(513)}
        with tempfile.TemporaryDirectory() as directory:
            refs = search_blocks('a' * 40, 'structs', records, Path(directory))
            self.assertEqual(len(refs), 2)
            restored = []
            for ref in refs:
                compressed = (Path(directory) / (ref['sha256'] + '.json.gz')).read_bytes()
                self.assertEqual(hashlib.sha256(compressed).hexdigest(), ref['sha256'])
                value = json.loads(gzip.decompress(compressed))
                self.assertEqual((value['revision'], value['page']), ('a' * 40, 'structs'))
                restored.extend(value['records'])
            self.assertEqual(restored, list(records.values()))

    def test_partial_records_resolve_names_without_loading_linked_definitions(self):
        session = Session()
        session.ingest('params', '// 3\n[reward]\ntype=obj\n', True)
        session.catalogue('items', json.dumps([{'id': 42, 'name': 'sword'}]))
        session.catalogue('structs', json.dumps([{'id': 7, 'name': 'reward_config'}]))
        session.ingest_record('structs', 7, '// 7\n[reward_config]\nparam=reward,sword\n')
        result = json.loads(session.query('detail', 'structs', 7))['data']
        self.assertEqual(result['rows'][0]['parsed'], [{'type': 'items', 'id': 42, 'text': 'sword'}])
        self.assertEqual(session.records['items'], {})
        self.assertNotIn('structs', session.loaded)
        session.discard('structs')
        self.assertEqual(json.loads(session.query('detail', 'structs', 7)), {'record': {'page': 'structs', 'id': 7}})

    def test_database_grid_chunks_preserve_typed_values_and_sparse_row_ids(self):
        session = Session()
        session.ingest('items', '// 0\n[sword]\n', True)
        session.ingest('structs', '// 0\n[settings]\n', True)
        session.ingest('dbtables', '// 88\n[materials]\ncolumn=col0,obj,int\ncolumn=col1,struct\n', True)
        session.ingest('dbrows', '// 0\n[first]\ntable=materials\ndata=col0,sword,2\ndata=col0,sword,3\ndata=col1,settings\n'
                       '// 127\n[empty]\ntable=materials\n// 128\n[null_item]\ntable=materials\ndata=col0,null,0\n'
                       '// 256\n[last]\ntable=materials\ndata=col1,settings\n', True)
        session.loaded.update(FILES)
        with tempfile.TemporaryDirectory() as directory:
            chunks = database_chunks('a' * 40, session, Path(directory))
            self.assertEqual(set(chunks), {0, 1, 2})
            records = {}
            for number, ref in chunks.items():
                raw = (Path(directory) / (ref['sha256'] + '.json.gz')).read_bytes()
                self.assertEqual(hashlib.sha256(raw).hexdigest(), ref['sha256'])
                value = json.loads(gzip.decompress(raw))
                self.assertEqual((value['revision'], value['page'], value['chunk']), ('a' * 40, 'dbrows', number))
                for key, record in value['records'].items():
                    self.assertEqual(int(key) // 128, number)
                    self.assertEqual(set(record), {'id', 'name', 'rows'})
                    self.assertEqual(record['rows'], session.detail('dbrows', int(key))['rows'])
                records.update(value['records'])
            values = [row['parsed'] for row in records['0']['rows'] if row['key'] == 'col0']
            self.assertEqual(values, [[{'type':'items','id':0,'text':'sword'},{'text':'2'}],
                                      [{'type':'items','id':0,'text':'sword'},{'text':'3'}]])
            self.assertEqual(len(records['127']['rows']), 1)
            self.assertEqual(records['128']['rows'][1]['parsed'], [{'text':'null'},{'text':'0'}])

    def test_table_membership_uses_listing_metadata_without_loading_row_definitions(self):
        session = Session()
        session.ingest('dbtables', '// 88\n[materials]\ncolumn=col0,int\n', True)
        session.catalogue('dbrows', json.dumps([{'id':0,'name':'first','table':'materials'},
                                               {'id':128,'name':'unrelated','table':'other'},
                                               {'id':256,'name':'last','table':'materials'}]))
        detail = session.detail('dbtables', 88)
        self.assertEqual(detail['dbrows'], [{'type':'dbrows','id':0,'text':'first'},
                                           {'type':'dbrows','id':256,'text':'last'}])
        self.assertNotIn('dbrows', session.loaded)
        self.assertEqual(session.records['dbrows'], {})

    def test_range_arriving_during_full_stream_does_not_hide_duplicate_source_ids(self):
        session = Session()
        source = '// 3\n[first]\nvalue=7\n'
        session.begin_stream('sequences')
        session.ingest_record('sequences', 3, source)
        session.ingest('sequences', source)
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            session.ingest('sequences', source)
