"""Publish retained comparisons and revision-wide candidate indexes for Changes."""
import argparse
import gzip
import hashlib
import json
from collections import defaultdict
from pathlib import Path

from builder.history import load_manifest, write_json

ROOT = Path(__file__).resolve().parents[1]
BLOCK_BYTES = 2 * 1024 * 1024


def object_file(output, value):
    raw = json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    compressed = gzip.compress(raw, mtime=0)
    digest = hashlib.sha256(compressed).hexdigest()
    path = output / (digest + '.json.gz')
    if not path.exists() or path.read_bytes() != compressed:
        temporary = path.with_suffix('.part')
        temporary.write_bytes(compressed)
        temporary.replace(path)
    return {'sha256': digest, 'bytes': len(compressed), 'rawBytes': len(raw)}


def publish(history_dir, output):
    history_dir, output = Path(history_dir), Path(output)
    output.mkdir(parents=True, exist_ok=True)
    catalogue = {'version': 1, 'snapshots': {}, 'reports': [], 'candidates': {}}
    candidates = defaultdict(dict)
    for descriptor in load_manifest(history_dir)['reports']:
        filename = descriptor['file']
        if Path(filename).name != filename:
            raise ValueError('Invalid comparison path')
        compressed = (history_dir / 'reports' / filename).read_bytes()
        if hashlib.sha256(compressed).hexdigest() != descriptor['sha256']:
            raise ValueError(f'Comparison checksum mismatch: {filename}')
        report = json.loads(gzip.decompress(compressed))
        if report.get('schema_version') != 1 or any(report[side] != descriptor[side] for side in ('before', 'after')):
            raise ValueError(f'Comparison identity mismatch: {filename}')
        before, after = report['before'], report['after']
        # The empty baseline describes an initial inventory, not an observed update.
        for snapshot in (before, after):
            if snapshot.get('sha'):
                catalogue['snapshots'][snapshot['sha']] = snapshot
        if not before.get('sha'):
            continue
        edge = len(catalogue['reports'])
        entry = {'before': before['sha'], 'after': after['sha'], 'types': {}}
        for page in report['types']:
            groups = report['changes'].get(page, {})
            summary = {kind: len(groups.get(kind, [])) for kind in ('added', 'removed', 'modified')}
            refs, rows, size, ids = [], [], 0, set()

            def flush():
                nonlocal rows, size
                if rows:
                    refs.append(object_file(output, {'version': 1, 'before': before['sha'],
                        'after': after['sha'], 'page': page, 'records': rows}))
                    rows, size = [], 0

            for kind in ('added', 'removed', 'modified'):
                for record in groups.get(kind, []):
                    identifier = record['id']
                    if not isinstance(identifier, int) or isinstance(identifier, bool) or identifier < 0 or identifier in ids:
                        raise ValueError(f'Invalid or duplicate {page} ID in {filename}')
                    ids.add(identifier)
                    row = {**record, 'kind': kind}
                    row_size = len(json.dumps(row, ensure_ascii=False).encode('utf-8'))
                    if rows and size + row_size > BLOCK_BYTES:
                        flush()
                    rows.append(row)
                    size += row_size
            flush()
            entry['types'][page] = {'summary': summary, 'objects': refs}
            if ids:
                candidates[page][str(edge)] = sorted(ids)
        catalogue['reports'].append(entry)
        del report
    for page, edges in candidates.items():
        catalogue['candidates'][page] = object_file(output, {'version': 1, 'page': page, 'edges': edges})
    # Publishing the catalogue last keeps previous content-addressed releases usable.
    write_json(output / 'index.json', catalogue)
    return catalogue


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--history-dir', type=Path, default=ROOT / 'history')
    parser.add_argument('--output', type=Path, default=ROOT / '.cache/runtime-metadata/changes')
    args = parser.parse_args()
    result = publish(args.history_dir, args.output)
    print(f"Published {len(result['reports'])} comparisons and {len(result['snapshots'])} snapshots")
