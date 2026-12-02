import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from builder.history import compact_record
from history.generator import compare_records, parse_dump
from history.normalization import ReferenceIndex
from tools.change_index import publish
from tools.package_runtime import package_parser


def snapshot(character, title):
    return {'sha': character * 40, 'title': title, 'date': title[:10], 'revision': '951', 'archive': None}


def retain(root, reports):
    (root / 'reports').mkdir()
    descriptors = []
    for i, report in enumerate(reports):
        data = gzip.compress(json.dumps(report).encode(), mtime=0)
        filename = f'{i}.json.gz'
        (root / 'reports' / filename).write_bytes(data)
        descriptors.append({'file': filename, 'sha256': hashlib.sha256(data).hexdigest(),
                            'before': report['before'], 'after': report['after']})
    (root / 'manifest.json').write_text(json.dumps({'schema_version': 1, 'reports': descriptors}))


class ChangesTests(unittest.TestCase):
    def test_export_preserves_empty_coverage_same_day_identities_and_candidate_ids(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); history = root / 'history'; history.mkdir()
            a = snapshot('a', '2026-11-17a-rev951'); b = snapshot('b', '2026-11-17b-rev951')
            c = snapshot('c', '2026-11-23-rev951')
            removed = {'id': 3, 'name': 'gone', 'fields': {'name': ['Gone']}, 'parsed_fields': {}}
            retain(history, [
                {'schema_version': 1, 'before': {'sha': None}, 'after': a, 'types': ['items'], 'changes': {}},
                {'schema_version': 1, 'before': a, 'after': b, 'types': ['items', 'npcs'], 'changes': {'items': {'removed': [removed]}}},
                {'schema_version': 1, 'before': b, 'after': c, 'types': ['items'], 'changes': {}},
            ])
            output = root / 'changes'; result = publish(history, output)
            self.assertEqual(len(result['snapshots']), 3)
            self.assertEqual(len(result['reports']), 2)
            self.assertEqual(result['reports'][0]['types']['npcs']['summary'], {'added': 0, 'removed': 0, 'modified': 0})
            self.assertNotIn('npcs', result['reports'][1]['types'])
            ref = result['candidates']['items']
            candidates = json.loads(gzip.decompress((output / (ref['sha256'] + '.json.gz')).read_bytes()))
            self.assertEqual(candidates['edges'], {'0': [3]})
            ref = result['reports'][0]['types']['items']['objects'][0]
            records = json.loads(gzip.decompress((output / (ref['sha256'] + '.json.gz')).read_bytes()))['records']
            self.assertEqual(records, [{**removed, 'kind': 'removed'}])
            self.assertEqual(result, publish(history, output))
            object_path = output / (ref['sha256'] + '.json.gz')
            object_path.write_bytes(b'corrupt local object')
            publish(history, output)
            self.assertEqual(hashlib.sha256(object_path.read_bytes()).hexdigest(), ref['sha256'])

    def test_bad_checksum_leaves_previous_catalogue_untouched(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); history = root / 'history'; history.mkdir()
            retain(history, [{'schema_version': 1, 'before': snapshot('a', '2026-11-17-rev951'),
                'after': snapshot('b', '2026-11-23-rev951'), 'types': [], 'changes': {}}])
            output = root / 'changes'; publish(history, output)
            old = (output / 'index.json').read_bytes()
            (history / 'reports/0.json.gz').write_bytes(b'broken')
            with self.assertRaisesRegex(ValueError, 'checksum'):
                publish(history, output)
            self.assertEqual((output / 'index.json').read_bytes(), old)

    def test_packaged_endpoint_engine_matches_cli_for_reverts_reassignments_and_lifecycle(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); runtime = root / 'runtime'; package_parser(runtime)
            before = '// 1\n[old_name]\ncost=10\n// 2\n[pet]\nparam=param_2,familiar\n// 3\n[removed]\nname=Gone\n// 5\n[cleared]\ncost=5\n// 8\n[unchanged_empty]\n'
            after = '// 1\n[new_name]\ncost=10\n// 2\n[pet]\nparam=pet,familiar\n// 4\n[added]\nname=New\n// 5\n[cleared]\n// 8\n[unchanged_empty]\n'
            paths = {}
            indexes = {}
            for side, text, npc_id in [('before', before, 3), ('after', after, 4)]:
                path = root / side; path.write_text(text); paths[side] = str(path)
                symbols = root / (side + '.sym'); symbols.write_text(f'{npc_id}\tfamiliar\n')
                params = root / (side + '-param.sym'); params.write_text('2\t' + ('param_2' if side == 'before' else 'pet') + '\tnpc\n')
                index = ReferenceIndex(); index.load_symbols(symbols, 'npc'); index.load_symbols(params, 'param'); index.load_config(path, 'obj'); indexes[side] = index
            groups, _ = compare_records('obj', parse_dump(before.splitlines(), paths['before']),
                parse_dump(after.splitlines(), paths['after']), indexes['before'], indexes['after'])
            expected = [{**compact_record(record, kind, 'items'), 'kind': kind}
                        for kind in ('added', 'removed', 'modified') for record in groups[kind]]
            script = '''import json,sys
from changes import Comparison
root=sys.argv[1]
c=Comparison()
for side in ('before','after'):
 c.symbols(side,'npc',root+'/'+side+'.sym')
 c.symbols(side,'param',root+'/'+side+'-param.sym')
 c.config(side,'obj',root+'/'+side)
c.indexes['before'].column_types['2:0']=('obj','int')
c.indexes['before'].components['1']['ambiguous']=None
saved={side:c.dump_index(side) for side in ('before','after')}
c=Comparison()
for side in ('before','after'):
 c.restore_index(side,saved[side])
 assert c.dump_index(side)==saved[side]
assert c.indexes['before'].column_types['2:0']==('obj','int')
print(c.compare('items','obj',root+'/before',root+'/after','[1,2,3,4,5,8,99]'))
'''
            result = subprocess.run([sys.executable, '-c', script, str(root)], cwd=runtime, capture_output=True, text=True, check=True)
            actual = json.loads(result.stdout)
            self.assertEqual(actual, expected)
            self.assertEqual({row['id'] for row in actual}, {2, 3, 4, 5})
            pet = next(row for row in actual if row['id'] == 2)['fields'][0]
            self.assertEqual(pet['before'], pet['after'])
            self.assertNotEqual(pet['before_references'], pet['after_references'])


if __name__ == '__main__':
    unittest.main()
