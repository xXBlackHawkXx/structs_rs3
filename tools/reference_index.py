"""Publish incoming references and parameter uses without config definitions."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import re

from builder.build import ROOT, FILES, PARAM_PAGES, BrowserData, field
from tools.prepare_views import Blocks, runtime_images, site_pages, paged_rows
from tools.reference_counts import SourceIds, latest_revision, load_records


def publish(revision, pages, output):
    if not re.fullmatch('[a-f0-9]{40}', revision):
        raise ValueError('A full immutable revision is required')
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    path = output / 'index.json'
    catalogue = json.loads(path.read_text()) if path.exists() else {'version': 1, 'snapshots': {}}
    directory = {}
    for page, entries in pages:
        if not re.fullmatch('[a-z_]+', page):
            raise ValueError('Invalid reference page')
        blocks = Blocks(revision, page, output)
        native_field = page.endswith('_params')
        previous = '' if native_field else -1
        for identifier, entry in entries:
            identifier = str(identifier) if native_field else int(identifier)
            if native_field and not re.fullmatch('[a-zA-Z0-9_]+', identifier):
                raise ValueError('Invalid field reference ID')
            if identifier <= previous or not native_field and identifier < 0:
                raise ValueError('Reference IDs must be unique and sorted')
            previous = identifier
            relation = {key: entry.get(key, []) for key in ('references', 'uses')}
            if native_field and not relation['references'] and entry.get('rows'):
                references = { (row['parsedKey']['type'], row['parsedKey']['id']): row['parsedKey']
                               for row in entry['rows'] if row.get('parsedKey') }
                relation['references'] = [references[key] for key in sorted(references)]
            if not relation['references'] and not relation['uses']:
                continue
            relation['complete'] = True
            relation['uses'], paging = paged_rows(revision, relation['uses'], output)
            if paging:
                paging['storage'] = 'reference-index'
                relation['usesPaging'] = paging
            runtime_images(relation)
            blocks.add(identifier, relation)
        blocks.flush()
        directory[page] = {'blocks': blocks.blocks}
    catalogue['snapshots'][revision] = directory
    temporary = path.with_suffix('.json.part')
    temporary.write_text(json.dumps(catalogue, separators=(',', ':')), encoding='utf-8')
    temporary.replace(path)
    return catalogue


def source_pages(revision):
    browser = BrowserData(*load_records(revision))
    # Keep distinct source IDs for native fields, without retaining their
    # parsed values or fetching every page of a field's uses in the browser.
    browser.field_uses = defaultdict(SourceIds)
    for page, records in browser.records.items():
        for record in records.values():
            browser.rows(page, record)

    def entries(page):
        if page in PARAM_PAGES:
            owner = PARAM_PAGES[page]
            for (source, key), identifiers in sorted(browser.field_uses.items()):
                if source == owner:
                    references = [{'type': owner, 'id': number, 'text': browser.records[owner][number]['name']}
                                  for number in sorted(identifiers)]
                    yield key, {'references': references, 'uses': []}
            return
        for identifier, record in sorted(browser.records[page].items()):
            refs = sorted(browser.refs.get((page, identifier), ()))
            references = [{'type': owner, 'id': number, 'text': browser.records[owner][number]['name']}
                          for owner, number in refs]
            uses = []
            if page == 'params':
                value_type = field(record, 'type', 'int')
                uses = [{'key': number, 'key_name': record['name'], 'raw': value, 'type': value_type,
                         'parsedKey': {'type': owner, 'id': number, 'text': browser.records[owner][number]['name']},
                         'parsed': [browser.resolve(value, value_type)]}
                        for owner in FILES for number, value in browser.uses.get((owner, identifier), [])]
            yield identifier, {'references': references, 'uses': uses}

    return ((page, entries(page)) for page in list(browser.records) + list(PARAM_PAGES))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--site', type=Path, help='Reuse a generated site for the same immutable snapshot')
    source.add_argument('--revision')
    source.add_argument('--latest', action='store_true')
    parser.add_argument('--output', type=Path, default=ROOT / '.cache' / 'runtime-metadata' / 'reference-index')
    args = parser.parse_args()
    if args.site:
        revision, pages = site_pages(args.site)
    else:
        revision = latest_revision() if args.latest else args.revision
        pages = source_pages(revision)
    publish(revision, pages, args.output)
    print(f'Published reference-only index for {revision}')


if __name__ == '__main__':
    main()
