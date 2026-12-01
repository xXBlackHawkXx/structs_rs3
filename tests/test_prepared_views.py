import gzip
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from builder.build import FILES, PARAM_PAGES
from runtime.browser import Session
from tools.prepare_views import publish, source_pages


class PreparedViewTests(unittest.TestCase):
    def test_large_field_views_publish_only_the_first_page_and_keep_all_remaining_uses(self):
        rows = [{'key': i, 'key_name': '2dxan', 'type': 'int', 'raw': str(i), 'parsed': [{'text': str(i)}]}
                for i in range(501)]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            result = publish('a' * 40, [('item_params', [('2dxan', {'id': '2dxan', 'rows': rows})])], root)
            def read(ref):
                return json.loads(gzip.decompress((root / (ref['sha256'] + '.json.gz')).read_bytes()))
            blocks = read(result['snapshots']['a' * 40]['item_params'])['blocks']
            detail = read(blocks[0]['data'])['entries']['2dxan']['detail']
            self.assertEqual(len(detail['rows']), 250)
            paging = detail['rowPaging']
            self.assertEqual((paging['total'], paging['size'], paging['types']), (501, 250, ['int']))
            self.assertEqual(detail['rows'] + read(paging['pages'][1])['rows'] + read(paging['pages'][2])['rows'], rows)

    def test_source_build_reuses_collected_native_fields_instead_of_rescanning_the_owner(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory);cache = root / '.cache' / ('a' * 40);cache.mkdir(parents=True)
            for page, suffix in FILES.items():
                text = '// 1\n[first]\n2dxan=100\n2dxan=200\n' if page == 'items' else ''
                (cache / ('dump.' + suffix)).write_text(text)
            original = Session.detail
            def detail(session, page, identifier):
                self.assertNotIn(page, PARAM_PAGES, 'Native fields must use the already collected rows')
                return original(session, page, identifier)
            with patch('tools.prepare_views.ROOT', root), patch('tools.prepare_views.download_file'), patch('tools.prepare_views.load_symbols', return_value={}), patch.object(Session, 'detail', detail):
                pages = dict(source_pages('a' * 40))
                fields = dict(pages['item_params'])
                self.assertEqual([row['raw'] for row in fields['2dxan']['rows']], ['100', '200'])
                self.assertTrue(all(row['parsedKey']['id'] == 1 for row in fields['2dxan']['rows']))
