"""Prepare bounded config views and reverse indexes for low-latency browsing."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import gzip
import json
from pathlib import Path
import re

from builder.build import ROOT, FILES, PARAM_PAGES, LOOKUP_PAGES, SYMBOL_FILES, download_file, field, load_symbols, parse_dump
from runtime.browser import Session
from tools.config_index import runtime_images, write_object
from tools.reference_counts import latest_revision, Ignore

PAGE_SIZE = 250
BLOCK_BYTES = 96 * 1024


def paged_rows(revision, rows, output):
    if len(rows) <= PAGE_SIZE:
        return rows, None
    pages = [None] + [write_object(output, {'version': 1, 'revision': revision, 'rows': rows[at:at + PAGE_SIZE]})
                      for at in range(PAGE_SIZE, len(rows), PAGE_SIZE)]
    return rows[:PAGE_SIZE], {'total': len(rows), 'size': PAGE_SIZE, 'pages': pages,
                             'types': sorted({row.get('type') or 'unknown' for row in rows})}


class Blocks:
    def __init__(self, revision, page, output):
        self.revision, self.page, self.output = revision, page, output
        self.entries, self.blocks, self.size = {}, [], 0

    def add(self, identifier, value):
        size = len(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode())
        if self.entries and self.size + size > BLOCK_BYTES:
            self.flush()
        self.entries[str(identifier)] = value
        self.size += size

    def flush(self):
        if not self.entries:
            return
        keys = list(self.entries)
        first, last = (keys[0], keys[-1]) if self.page.endswith('_params') else (int(keys[0]), int(keys[-1]))
        ref = write_object(self.output, {'version': 1, 'revision': self.revision, 'page': self.page, 'entries': self.entries})
        self.blocks.append({'first': first, 'last': last, 'data': ref})
        self.entries, self.size = {}, 0


def publish(revision, pages, output):
    if not re.fullmatch('[a-f0-9]{40}', revision):
        raise ValueError('A full immutable revision is required')
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    path = output / 'index.json'
    catalogue = json.loads(path.read_text()) if path.exists() else {'version': 1, 'snapshots': {}}
    directory = {}
    for page, entries in pages:
        blocks = Blocks(revision, page, output)
        for identifier, original in entries:
            data = dict(original)
            runtime_images(data)
            references, uses = data.pop('references', []), data.pop('uses', [])
            relation = {'references': references, 'uses': [], 'complete': True}
            relation['uses'], paging = paged_rows(revision, uses, output)
            if paging:
                relation['usesPaging'] = paging
            relation['totalUses'] = len(uses)
            if len(references) > PAGE_SIZE:
                groups = defaultdict(list)
                for reference in references:
                    groups[reference['type']].append(reference)
                relation['referenceCount'] = len(references)
                relation['referenceGroups'] = []
                relation['references'] = []
                for group, refs in groups.items():
                    first, paging = paged_rows(revision, refs, output)
                    relation['referenceGroups'].append({'type': group, 'count': len(refs), 'first': first, 'paging': paging})
            if page.endswith('_params'):
                data['rows'], paging = paged_rows(revision, data['rows'], output)
                if paging:
                    data['rowPaging'] = paging
            data['references'], data['referencesPending'] = [], not page.endswith('_params')
            blocks.add(identifier, {'detail': data, 'related': relation})
        blocks.flush()
        directory[page] = write_object(output, {'version': 1, 'revision': revision, 'page': page, 'blocks': blocks.blocks})
    catalogue['snapshots'][revision] = directory
    catalogue['schema'] = 2
    temporary = path.with_suffix('.json.part')
    temporary.write_text(json.dumps(catalogue, separators=(',', ':')), encoding='utf-8')
    temporary.replace(path)
    return catalogue


def site_pages(site):
    data = Path(site) / 'data'
    manifest = json.loads((data / 'manifest.json').read_text())
    def entries(page):
        files = [p for p in (data / page).iterdir() if p.name not in ('index.json', 'index.json.gz')]
        files.sort(key=lambda p: p.name if page.endswith('_params') else int(p.name.split('.')[0]))
        for path in files:
            raw = gzip.decompress(path.read_bytes()) if path.suffix == '.gz' else path.read_bytes()
            chunk = json.loads(raw)
            for key in sorted(chunk, key=str if page.endswith('_params') else int):
                yield key, chunk[key]
    return manifest['revision'], ((page, entries(page)) for page in manifest['counts'])


def source_pages(revision):
    cache = ROOT / '.cache' / revision
    paths = [f'config/dump.{kind}' for kind in FILES.values()] + [f'symbols/{name}.sym' for name in SYMBOL_FILES.values()]
    with ThreadPoolExecutor(max_workers=4) as executor:
        list(executor.map(lambda path: download_file(path, revision, cache), paths))
    session = Session()
    for page, kind in FILES.items():
        with (cache / ('dump.' + kind)).open(encoding='utf-8-sig') as source:
            records = list(parse_dump(source))
        session.records[page] = {record['id']: record for record in records}
        if len(records) != len(session.records[page]):
            raise ValueError(f'Duplicate {page} IDs')
        session.loaded.add(page)
    session.symbols = load_symbols(cache / 'symbols')
    browser = session.get_browser()
    class Discard(Ignore):
        def add(self, value):
            pass
    # Incoming references have their own published index. Retain only the
    # native-field uses needed for these paged views.
    browser.refs = defaultdict(Discard)
    browser.uses = defaultdict(Discard)
    for page, records in browser.records.items():
        for record in records.values():
            browser.rows(page, record)
    def entries(page):
        if page in PARAM_PAGES:
            owner = PARAM_PAGES[page]
            for (source, key), uses in sorted(browser.field_uses.items()):
                if source == owner:
                    rows = [{'key': identifier, 'key_name': key, 'raw': raw, 'type': kind,
                             'parsedKey': {'type': owner, 'id': identifier, 'text': browser.records[owner][identifier]['name']},
                             'parsed': parsed} for identifier, raw, kind, parsed in uses]
                    yield key, {'id': key, 'name': key, 'rows': rows, 'references': [], 'referencesPending': False}
            return
        for identifier in sorted(browser.records[page]):
            detail = session.detail(page, identifier)
            yield identifier, detail
    return ((page, entries(page)) for page in list(FILES) + list(LOOKUP_PAGES) + list(PARAM_PAGES))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--site', type=Path)
    source.add_argument('--revision')
    source.add_argument('--latest', action='store_true')
    parser.add_argument('--output', type=Path, default=ROOT / '.cache' / 'runtime-metadata' / 'prepared-views')
    args = parser.parse_args()
    if args.site:
        revision, pages = site_pages(args.site)
    else:
        revision = latest_revision() if args.latest else args.revision
        path = args.output / 'index.json'
        if path.exists():
            catalogue = json.loads(path.read_text())
            pages = catalogue['snapshots'].get(revision, {})
            if catalogue.get('schema') == 2 and (set(FILES) | set(LOOKUP_PAGES) | set(PARAM_PAGES)) <= pages.keys():
                if all((args.output / (ref['sha256'] + '.json.gz')).is_file() for ref in pages.values()):
                    print(f'Prepared views already published for {revision}')
                    return
        pages = source_pages(revision)
    publish(revision, pages, args.output)
    print(f'Published prepared config and reference views for {revision}')


if __name__ == '__main__':
    main()
