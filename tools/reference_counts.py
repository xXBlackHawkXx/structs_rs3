"""Publish compact reference counts separately from streamed config definitions."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import json
from pathlib import Path
import re

from builder.build import (ROOT, FILES, PARAM_PAGES, LOOKUP_PAGES, SYMBOL_FILES, BrowserData,
                           download_file, load_symbols, parse_dump, request, unquote, split_values)
from builder.field_types import native_field_type

ASSET_PAGES = {'sprites', 'sounds', 'music', 'jingles'}
AUDIO_SYMBOL_FILES = {'sound': 'vorbis', 'midi': 'midi', 'jingle': 'jingle'}
AUDIO_TYPES = {'sound', 'synth', 'vorbis', 'midi', 'jingle'}


class SourceIds(set):
    def append(self, row):
        self.add(row[0])


class Ignore:
    def append(self, row):
        pass


def index_counts(records, symbols):
    class ReferenceBrowser(BrowserData):
        def resolve(self, value, value_type, source=None):
            if value_type in {'graphic'} | AUDIO_TYPES and source is not None:
                name = unquote(value)
                symbol = 'sound' if value_type in {'synth', 'vorbis'} else value_type
                identifier = self.symbols.get(symbol, {}).get(name)
                if identifier is None and re.fullmatch(r'\d+', name):
                    identifier = int(name)
                if identifier is not None:
                    page = 'sprites' if value_type == 'graphic' else 'sounds' if symbol == 'sound' else 'music'
                    self.refs[page, identifier].add(source)
            return super().resolve(value, value_type, source)

        def rows(self, page, record, collect=True):
            # Native sound tuples aren't all expanded by the display parser.
            # Use their declared positions; names/integers in other fields
            # must never become references merely because they match an ID.
            if collect:
                for key, value in record['fields']:
                    types = [kind.strip() for kind in native_field_type(page, key, record).split(',')]
                    if not any(kind.removesuffix('[]') in AUDIO_TYPES for kind in types):
                        continue
                    parts = split_values(value)
                    for index, kind in enumerate(types):
                        audio_type = kind.removesuffix('[]')
                        if audio_type in AUDIO_TYPES:
                            for part in parts[index:] if kind.endswith('[]') else parts[index:index + 1]:
                                self.resolve(part, audio_type, (page, record['id']))
            return super().rows(page, record, collect)

    browser = ReferenceBrowser(records, symbols)
    browser.uses = defaultdict(Ignore)
    browser.field_uses = defaultdict(SourceIds)
    for page, records in browser.records.items():
        for record in records.values():
            browser.rows(page, record)
    indexes = {page: [{'id': number, 'refs': len(browser.refs.get((page, number), ()))}
                      for number in records] for page, records in browser.records.items()}
    for page, owner in PARAM_PAGES.items():
        indexes[page] = [{'id': key, 'refs': len(ids)}
                         for (source, key), ids in browser.field_uses.items() if source == owner]
    sprite_ids = set(symbols.get('graphic', {}).values()) | {identifier for page, identifier in browser.refs if page == 'sprites'}
    indexes['sprites'] = [{'id': identifier, 'refs': len(browser.refs['sprites', identifier]),
                          'sources': sorted(browser.refs['sprites', identifier])}
                         for identifier in sorted(sprite_ids)]
    for page, kinds in (('sounds', ('sound',)), ('music', ('midi', 'jingle'))):
        identifiers = {identifier for kind in kinds for identifier in symbols.get(kind, {}).values()}
        identifiers.update(identifier for target, identifier in browser.refs if target == page)
        indexes[page] = [{'id': identifier, 'refs': len(browser.refs[page, identifier]),
                          'sources': sorted(browser.refs[page, identifier])}
                         for identifier in sorted(identifiers)]
    # MIDI and jingle symbols address the same recording ID. The published
    # recording indexes choose which table contains it; references of either
    # declared type count towards that underlying recording.
    indexes['jingles'] = indexes['music']
    return indexes


def publish(revision, indexes, output):
    if not re.fullmatch('[a-f0-9]{40}', revision):
        raise ValueError('A full immutable revision is required')
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    path = output / 'index.json'
    catalogue = json.loads(path.read_text()) if path.exists() else {'version': 1, 'snapshots': {}}
    pages = {}
    for page, rows in indexes.items():
        if not re.fullmatch('[a-z_]+', page) or len({r['id'] for r in rows}) != len(rows):
            raise ValueError('Invalid reference count index')
        if any(type(row['refs']) is not int or row['refs'] < 0 for row in rows):
            raise ValueError('Invalid reference count')
        if page.endswith('_params'):
            counts = {str(row['id']): row['refs'] for row in rows}
        else:
            if any(type(row['id']) is not int or not 0 <= row['id'] < 2_000_000 for row in rows):
                raise ValueError('Invalid numeric config ID')
            counts = [0] * (max((row['id'] for row in rows), default=-1) + 1)
            for row in rows:
                counts[row['id']] = row['refs']
        value = {'version': 1, 'revision': revision, 'page': page, 'records': len(rows), 'counts': counts}
        if page in ASSET_PAGES:
            value['sources'] = {str(row['id']): row['sources'] for row in rows if row['refs']}
        raw = json.dumps(value, separators=(',', ':')).encode()
        compressed = gzip.compress(raw, mtime=0)
        digest = hashlib.sha256(compressed).hexdigest()
        (output / f'{digest}.json.gz').write_bytes(compressed)
        pages[page] = {'sha256': digest, 'bytes': len(compressed), 'rawBytes': len(raw), 'records': len(rows)}
    catalogue['snapshots'][revision] = pages
    temporary = output / 'index.json.part'
    temporary.write_text(json.dumps(catalogue, separators=(',', ':')), encoding='utf-8')
    temporary.replace(path)
    return catalogue


def from_site(site):
    data = Path(site) / 'data'
    manifest = json.loads((data / 'manifest.json').read_text())
    indexes = {}
    for page in manifest['counts']:
        path = data / page / 'index.json'
        raw = path.read_bytes() if path.exists() else gzip.decompress(path.with_suffix('.json.gz').read_bytes())
        indexes[page] = json.loads(raw)
    return manifest['revision'], indexes


def latest_revision():
    # Current dump discovery must not be pinned to an older history publication.
    with request('https://archive.rsprox.net/dumps/rs3/index.json', revalidate=True) as response:
        catalogue = json.load(response)
    if catalogue.get('version') not in (1, 2, 3) or catalogue.get('kind') != 'rs3-dump-index' or not isinstance(catalogue.get('dumps'), list):
        raise ValueError('Invalid current snapshot catalogue')
    snapshots = [d for d in catalogue['dumps']
                 if (d.get('environment') or d.get('openRs2', {}).get('environment') or 'live') == 'live']
    if not snapshots or any(not re.fullmatch('[a-f0-9]{40}', d.get('commitSha', '')) for d in snapshots):
        raise ValueError('Invalid current cache snapshot')
    cache = snapshots[0].get('openRs2', {}).get('id')
    if type(cache) is not int or cache < 0:
        raise ValueError('The latest published dump has no exact OpenRS2 cache identity')
    return snapshots[0]['commitSha']


def load_records(revision, *, audio_symbols=False):
    if not re.fullmatch('[a-f0-9]{40}', revision):
        raise ValueError('A full immutable revision is required')
    cache = ROOT / '.cache' / revision
    paths = [f'config/dump.{kind}' for kind in FILES.values()] + [f'symbols/{name}.sym' for name in SYMBOL_FILES.values()]
    if audio_symbols:
        paths += [f'symbols/{name}.sym' for name in set(AUDIO_SYMBOL_FILES.values())]
    with ThreadPoolExecutor(max_workers=4) as executor:
        list(executor.map(lambda path: download_file(path, revision, cache), paths))
    records = {}
    for page, kind in FILES.items():
        with (cache / f'dump.{kind}').open(encoding='utf-8-sig') as source:
            rows = list(parse_dump(source))
        records[page] = {r['id']: r for r in rows}
        if len(records[page]) != len(rows):
            raise ValueError(f'Duplicate {page} IDs')
    symbols = load_symbols(cache / 'symbols')
    if audio_symbols:
        for kind, filename in AUDIO_SYMBOL_FILES.items():
            symbols[kind] = {parts[1]: int(parts[0])
                             for line in (cache / 'symbols' / f'{filename}.sym').read_text(encoding='utf-8-sig').splitlines()
                             if len(parts := line.split('\t')) >= 2 and parts[0].isdigit()}
    return records, symbols


def generate(revision):
    return index_counts(*load_records(revision, audio_symbols=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--site', type=Path, help='Reuse verified indexes from a generated site')
    source.add_argument('--revision', help='Index one full immutable dump revision')
    source.add_argument('--latest', action='store_true', help='Index the latest published live revision if missing')
    parser.add_argument('--output', type=Path, default=ROOT / '.cache' / 'runtime-metadata' / 'reference-counts')
    parser.add_argument('--summary', type=Path, help='Also refresh the lightweight total-count summary')
    args = parser.parse_args()
    if args.site:
        revision, indexes = from_site(args.site)
    else:
        revision = latest_revision() if args.latest else args.revision
        path = args.output / 'index.json'
        if path.exists():
            pages = json.loads(path.read_text())['snapshots'].get(revision, {})
            complete = set(FILES) | set(PARAM_PAGES) | set(LOOKUP_PAGES) | ASSET_PAGES
            if complete <= pages.keys() and all(
                (args.output / (ref['sha256'] + '.json.gz')).is_file()
                and hashlib.sha256((args.output / (ref['sha256'] + '.json.gz')).read_bytes()).hexdigest() == ref['sha256']
                for ref in pages.values()
            ):
                print(f'Reference counts already published for {revision}')
                return
        indexes = generate(revision)
    publish(revision, indexes, args.output)
    if args.summary:
        summary = json.loads(args.summary.read_text()) if args.summary.exists() else {}
        if summary.get('revision') != revision:
            summary = {'version': 1, 'revision': revision, 'counts': {}}
        summary['counts'].update({page: len(rows) for page, rows in indexes.items() if page not in ASSET_PAGES})
        args.summary.parent.mkdir(parents=True, exist_ok=True)
        args.summary.write_text(json.dumps(summary, indent=2) + '\n', encoding='utf-8')
    print(f'Published reference counts for {revision}: {len(indexes)} config types')


if __name__ == '__main__':
    main()
