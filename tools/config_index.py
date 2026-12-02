"""Publish listings, bounded raw-field search objects and config byte offsets."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import json
from pathlib import Path
import re

from builder.build import ROOT, FILES, PARAM_PAGES, LOOKUP_PAGES, SYMBOL_FILES, download_file, field, load_symbols, parse_dump
from runtime.browser import Session
from tools.reference_counts import latest_revision

BLOCK_SIZE = 1024


def record_ranges(raw):
    start = 3 if raw.startswith(b'\xef\xbb\xbf') else 0
    headers = list(re.finditer(rb'^//[ \t]*(\d+)[ \t]*\r?$', raw[start:], re.M))
    result = {}
    for index, match in enumerate(headers):
        number = int(match[1])
        offset = start + match.start()
        end = start + headers[index + 1].start() if index + 1 < len(headers) else len(raw)
        if number in result:
            raise ValueError('Duplicate config ID')
        result[number] = [offset, end - offset, hashlib.sha256(raw[offset:end]).hexdigest()]
    return result


def write_object(output, value):
    raw = json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()
    compressed = gzip.compress(raw, mtime=0)
    digest = hashlib.sha256(compressed).hexdigest()
    (output / (digest + '.json.gz')).write_bytes(compressed)
    return {'sha256': digest, 'bytes': len(compressed), 'rawBytes': len(raw)}


def runtime_images(value):
    if isinstance(value, dict):
        if value.get('kind') == 'image':
            match = re.search(r'/rs3-graphic/(\d+)-\d+\.png$', value.get('src', ''))
            if match:
                value['src'] = 'runtime-sprite:' + match[1]
        for child in value.values():
            runtime_images(child)
    elif isinstance(value, list):
        for child in value:
            runtime_images(child)


def database_chunks(revision, session, output):
    chunks, records = {}, {}
    number = None
    def flush():
        if records:
            chunks[number] = write_object(output, {'version': 1, 'revision': revision,
                                                  'page': 'dbrows', 'chunk': number, 'records': records})
    for identifier in sorted(session.records['dbrows']):
        current = identifier // 128
        if number is not None and current != number:
            flush()
            records = {}
        number = current
        detail = session.detail('dbrows', identifier)
        record = {key: detail[key] for key in ('id', 'name', 'rows')}
        runtime_images(record)
        records[str(identifier)] = record
    flush()
    return chunks


def search_blocks(revision, page, records, output):
    """Bound raw-field search objects independently of numeric ID sparsity."""
    blocks, batch, size = [], [], 0
    def flush():
        if batch:
            blocks.append(write_object(output, {'version': 1, 'revision': revision,
                                                'page': page, 'records': batch}))
    for identifier in sorted(records):
        record = records[identifier]
        length = len(json.dumps(record, ensure_ascii=False).encode('utf-8'))
        if batch and (len(batch) >= 512 or size + length > 1024 * 1024):
            flush()
            batch, size = [], 0
        batch.append(record)
        size += length
    flush()
    return blocks


def publish(revision, session, dumps, output):
    if not re.fullmatch('[a-f0-9]{40}', revision):
        raise ValueError('A full immutable revision is required')
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    path = output / 'index.json'
    catalogue = json.loads(path.read_text()) if path.exists() else {'version': 1, 'snapshots': {}}
    pages = {}
    for page in list(FILES) + list(LOOKUP_PAGES) + list(PARAM_PAGES):
        rows = session.index(page)
        if page == 'dbrows':
            for row in rows:
                row['table'] = field(session.records[page][row['id']], 'table')
        entry = {'index': write_object(output, {'version': 1, 'revision': revision, 'page': page, 'rows': rows})}
        if page == 'dbrows':
            entry['gridChunks'] = database_chunks(revision, session, output)
        if page in dumps:
            raw = dumps[page].read_bytes() if isinstance(dumps[page], Path) else dumps[page]
            ranges = record_ranges(raw)
            if set(ranges) != set(session.records[page]):
                raise ValueError(f'Record offsets do not match {page}')
            entry['source'] = {'path': 'config/dump.' + FILES[page], 'bytes': len(raw)}
            entry['search'] = search_blocks(revision, page, session.records[page], output)
            blocks = {}
            for number, descriptor in ranges.items():
                blocks.setdefault(number // BLOCK_SIZE, {})[number] = descriptor
            entry['blocks'] = {number: write_object(output, {'version': 1, 'revision': revision, 'page': page, 'records': records})
                               for number, records in blocks.items()}
        pages[page] = entry
    catalogue['snapshots'][revision] = pages
    temporary = path.with_suffix('.json.part')
    temporary.write_text(json.dumps(catalogue, separators=(',', ':')), encoding='utf-8')
    temporary.replace(path)
    return catalogue


def generate(revision, output):
    cache = ROOT / '.cache' / revision
    paths = [f'config/dump.{kind}' for kind in FILES.values()] + [f'symbols/{name}.sym' for name in SYMBOL_FILES.values()]
    with ThreadPoolExecutor(max_workers=4) as executor:
        list(executor.map(lambda path: download_file(path, revision, cache), paths))
    session = Session()
    dumps = {page: cache / f'dump.{kind}' for page, kind in FILES.items()}
    for page, path in dumps.items():
        with path.open(encoding='utf-8-sig') as source:
            records = list(parse_dump(source))
        session.records[page] = {record['id']: record for record in records}
        if len(session.records[page]) != len(records):
            raise ValueError(f'Duplicate {page} IDs')
        session.loaded.add(page)
    session.symbols = load_symbols(cache / 'symbols')
    return publish(revision, session, dumps, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--revision')
    source.add_argument('--latest', action='store_true')
    parser.add_argument('--output', type=Path, default=ROOT / '.cache' / 'runtime-metadata' / 'config-index')
    args = parser.parse_args()
    revision = latest_revision() if args.latest else args.revision
    if not re.fullmatch('[a-f0-9]{40}', revision):
        raise ValueError('A full immutable revision is required')
    path = args.output / 'index.json'
    if path.exists():
        pages = json.loads(path.read_text())['snapshots'].get(revision, {})
        if ((set(FILES) | set(PARAM_PAGES) | set(LOOKUP_PAGES)) <= pages.keys()
                and 'gridChunks' in pages.get('dbrows', {})
                and all('search' in pages[page] for page in FILES)):
            refs = [ref for page in pages.values() for ref in [page['index'], *page.get('blocks', {}).values(), *page.get('gridChunks', {}).values(), *page.get('search', [])]]
            if all((args.output / (ref['sha256'] + '.json.gz')).exists() for ref in refs):
                print(f'Config index already published for {revision}')
                return
    generate(revision, args.output)
    print(f'Published listing and record offsets for {revision}')


if __name__ == '__main__':
    main()
