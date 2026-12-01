"""In-memory adapter for the existing parsers, executed in a browser worker.

No cache data is bundled with the application. The worker feeds complete record
batches from streamed immutable dumps into this session.
"""
import json
import re
from collections import defaultdict
from builder.build import (BrowserData, FILES, PARAM_PAGES, FIELD_PAGES,
                           LOOKUP_PAGES, TYPE_PAGES, DISPLAY_FIELDS,
                           parse_dump, split_values, unquote, field)
from builder.extra_configs import PREVIEW_KEYS


class NeedPage(Exception):
    pass


class NeedSymbol(Exception):
    pass


class NeedRecord(Exception):
    def __init__(self, page, identifier):
        self.page, self.identifier = page, identifier


class Session:
    def __init__(self):
        self.records = {page: {} for page in FILES}
        self.symbols = {}
        self.loaded = set()
        self.catalogues = {}
        self.stream_ids = {}
        self.browser = None
        self.reference_target = None
        self.reference_parts = {}
        self.reference_scans = 0

    def refresh_browser(self, page):
        """Extend name lookups once instead of rebuilding all loaded collections."""
        if self.browser is None:
            return
        records = self.catalogues.get(page, {}) | self.records.get(page, {})
        self.browser.records[page] = records
        self.browser.names[page] = {r['name']: r['id'] for r in records.values()}
        for record in self.catalogues.get(page, {}).values():
            if record.get('preview'):
                self.browser.previews[page, record['id']] = record['preview']
        if page == 'params':
            self.browser.params = {r['name']: r for r in self.records[page].values()}
        if page in PREVIEW_KEYS:
            for record in self.records[page].values():
                for key in PREVIEW_KEYS[page]:
                    value = field(record, key)
                    if value and 'graphic' in self.symbols:
                        preview = self.browser.resolve(value, 'graphic')
                        if preview.get('kind') == 'image':
                            self.browser.previews[page, record['id']] = preview
                            break

    def ingest(self, page, text, final=False):
        records = self.records[page]
        for record in parse_dump(text.splitlines()):
            if record['id'] in records:
                # A foreground range can arrive during a background full scan.
                # Duplicates inside that full scan still fail validation.
                if (page not in self.stream_ids or record['id'] in self.stream_ids[page]
                        or records[record['id']] != record):
                    raise ValueError(f'Duplicate {page} ID {record["id"]}')
            if page in self.stream_ids:
                self.stream_ids[page].add(record['id'])
            records[record['id']] = record
        if final:
            self.stream_ids.pop(page, None)
            self.loaded.add(page)
            self.refresh_browser(page)
        return len(records)

    def catalogue(self, page, text):
        rows = json.loads(text)
        self.catalogues[page] = {r['id']: {'id': r['id'], 'name': r['name'],
                                'fields': [('table', r['table'])] if 'table' in r else [],
                                'preview': r.get('preview')} for r in rows}
        self.refresh_browser(page)

    def ingest_record(self, page, identifier, text):
        rows = list(parse_dump(text.splitlines()))
        if len(rows) != 1 or rows[0]['id'] != int(identifier):
            raise ValueError('Config byte range contains an unexpected record')
        self.records[page][int(identifier)] = rows[0]
        self.refresh_browser(page)

    def has_record(self, page, identifier):
        return int(identifier) in self.records[page]

    def begin_stream(self, page):
        self.discard(page)
        self.stream_ids[page] = set()

    def discard(self, page):
        self.records[page] = {}
        self.loaded.discard(page)
        self.stream_ids.pop(page, None)
        self.browser = None
        self.reference_parts = {key:value for key,value in self.reference_parts.items() if key[0] != page and key[2] != page}

    def symbols_text(self, kind, text):
        self.symbols[kind] = {parts[1]: int(parts[0]) for line in text.splitlines()
                              if len(parts := line.split('\t')) >= 2 and parts[0].isdigit()}
        if self.browser is not None:
            self.browser.symbols = self.symbols
            for page, symbol in LOOKUP_PAGES.items():
                if symbol == kind:
                    self.browser.names[page] = self.symbols[kind]
                    self.browser.records[page] = {number:{'id':number,'name':name,'fields':[]} for name,number in self.symbols[kind].items()}
            if kind == 'graphic':
                for page in PREVIEW_KEYS:
                    self.refresh_browser(page)

    def get_browser(self):
        if self.browser is None:
            session = self

            class RuntimeBrowser(BrowserData):
                def resolve(self, value, value_type, source=None):
                    page = TYPE_PAGES.get(value_type)
                    if session.reference_target is not None and source is not None and page != session.reference_target[0]:
                        return {'text': unquote(value)}
                    kind = LOOKUP_PAGES.get(page) or ('graphic' if value_type == 'graphic' else None)
                    if kind and kind not in session.symbols and page not in session.catalogues:
                        raise NeedSymbol(kind)
                    if (page in FILES and page not in session.loaded and page not in session.catalogues
                            and unquote(value) not in ('null', '-1', '')):
                        raise NeedPage(page)
                    result = super().resolve(value, value_type, source)
                    if result.get('type') == 'cursors':
                        preview = self.previews.get(('cursors', result['id']))
                        if preview:
                            result['preview'] = preview
                    if result.get('kind') == 'image':
                        identifier = result['src'].rsplit('/', 1)[-1].split('-')[0]
                        result['src'] = f'runtime-sprite:{identifier}'
                    return result

            # Preview generation only resolves graphics and needs no config dependencies.
            self.browser = RuntimeBrowser(self.records, self.symbols)
            for page in self.catalogues:
                self.refresh_browser(page)
        return self.browser

    def summary(self, page, record):
        identifier, name = record['id'], record['name']
        display = unquote(field(record, DISPLAY_FIELDS.get(page, 'name')))
        size = sum(k not in ('inputtype', 'outputtype', 'default') for k, _ in record['fields']) if page == 'enums' else len(record['fields'])
        entry = {'id': identifier, 'name': name, 'display': display, 'size': size, 'refs': None}
        if page == 'params':
            entry['type'] = field(record, 'type', 'int')
        if page == 'enums':
            entry.update(keyType=field(record, 'inputtype'), valType=field(record, 'outputtype'))
        if self.browser is not None:
            entry['preview'] = self.browser.previews.get((page, identifier))
        return entry

    def index(self, page):
        if page in PREVIEW_KEYS:
            self.get_browser()
        if page in LOOKUP_PAGES:
            if page in self.catalogues and LOOKUP_PAGES[page] not in self.symbols:
                return [{'id': r['id'], 'name': r['name'], 'size': 0, 'refs': None} for r in self.catalogues[page].values()]
            return [{'id': identifier, 'name': name, 'size': 0, 'refs': None}
                    for name, identifier in self.symbols.get(LOOKUP_PAGES[page], {}).items()]
        if page in PARAM_PAGES:
            owner = PARAM_PAGES[page]
            browser = self.get_browser()
            uses = defaultdict(list)
            for record in self.records[owner].values():
                for row in browser.rows(owner, record, collect=False):
                    if row.get('kind') != 'param':
                        uses[row['key']].append(row)
            return [{'id': key, 'name': key, 'size': len(rows), 'refs': None,
                     'type': ' / '.join(sorted({row['type'] for row in rows if row['type']})),
                     'example': rows[0]['raw']} for key, rows in sorted(uses.items())]
        return [self.summary(page, record) for _, record in sorted(self.records[page].items())]

    def count(self, page):
        if page in LOOKUP_PAGES:
            return len(self.symbols.get(LOOKUP_PAGES[page], self.catalogues.get(page, {})))
        if page in PARAM_PAGES:
            return len({key for record in self.records[PARAM_PAGES[page]].values()
                        for key, _ in record['fields'] if key != 'param'})
        return len(self.records[page])

    def detail(self, page, identifier):
        browser = self.get_browser()
        if page in LOOKUP_PAGES:
            record = browser.records[page].get(int(identifier))
            return None if record is None else self.summary(page, record) | {'rows': [], 'references': [], 'referencesPending': True}
        if page in PARAM_PAGES:
            owner, rows = PARAM_PAGES[page], []
            for record in self.records[owner].values():
                for row in browser.rows(owner, record, collect=False):
                    if row['key'] == identifier and row.get('kind') != 'param':
                        rows.append({'key': record['id'], 'key_name': identifier,
                                     'raw': row['raw'], 'type': row['type'],
                                     'parsedKey': {'type': owner, 'id': record['id'], 'text': record['name']},
                                     'parsed': row['parsed']})
            return {'id': identifier, 'name': identifier, 'rows': rows, 'references': [], 'referencesPending': True} if rows else None
        record = self.records[page].get(int(identifier))
        if record is None:
            if int(identifier) in self.catalogues.get(page, {}):
                raise NeedRecord(page, int(identifier))
            return None
        rows = browser.rows(page, record, collect=False)
        payload = self.summary(page, record) | {
            'rows': rows, 'references': [], 'referencesPending': True,
            'source': f'// {identifier}\n[{record["name"]}]\n' + '\n'.join(f'{k}={v}' for k, v in record['fields'])}
        if page == 'dbtables':
            if 'dbrows' not in self.loaded and 'dbrows' not in self.catalogues:
                raise NeedPage('dbrows')
            payload['dbrows'] = [{'type': 'dbrows', 'id': r['id'], 'text': r['name']}
                                 for r in browser.records['dbrows'].values()
                                 if field(r, 'table') == record['name']]
        if page == 'params':
            payload['uses'] = []
            payload['usesPending'] = True
        return payload

    def reference_part(self, page, identifier, owner):
        identifier = int(identifier)
        cache_key = (page, identifier, owner)
        if cache_key in self.reference_parts:
            return self.reference_parts[cache_key]
        if owner not in self.loaded:
            raise NeedPage(owner)
        if page in FILES and page not in self.loaded and page not in self.catalogues:
            raise NeedPage(page)
        self.reference_target = (page, identifier)
        try:
            result = self.scan_references(page, identifier, owner)
            self.reference_parts[cache_key] = result
            self.reference_scans += 1
            return result
        finally:
            self.reference_target = None

    def scan_references(self, page, identifier, owner):
        browser = self.get_browser()
        class Sink:
            def add(self, value):
                pass

            def append(self, value):
                pass

        class Selected(defaultdict):
            def __init__(self, selected, factory):
                super().__init__(factory)
                self.selected = selected

            def __getitem__(self, key):
                return super().__getitem__(key) if self.selected(key) else Sink()

        # Index only the requested target; a reference scan must not retain a
        # second, complete graph or millions of native-field usage rows.
        browser.refs = Selected(lambda key: key == (page, int(identifier)), set)
        browser.uses = Selected(lambda key: page == 'params' and key[1] == int(identifier), list)
        browser.field_uses = defaultdict(Sink)
        target = browser.records.get(page, {}).get(identifier)
        if target is None:
            return {'references': [], 'uses': [], 'candidates': 0}
        # Token filtering is deliberately broad. The original typed parser still
        # validates every candidate, so literal strings and unrelated numbers do
        # not become false incoming references.
        tokens = [r'0*' + str(identifier)]
        if target['name']:
            tokens.append(re.escape(target['name']))
        pattern = re.compile(r'(?<![\w])(?:' + '|'.join(tokens) + r')(?![\w])')
        candidates = 0
        context = {'type', 'inputtype', 'outputtype', 'domain', 'table', 'column'}
        for record in self.records[owner].values():
            selected, matched = [], False
            for key, value in record['fields']:
                match = pattern.search(value)
                if match or key in context:
                    selected.append((key, value))
                matched = matched or bool(match)
            if matched:
                browser.rows(owner, record | {'fields': selected})
                candidates += 1
        refs = [{'type': owner, 'id': number, 'text': browser.records[owner][number]['name']}
                for owner, number in sorted(browser.refs[page, int(identifier)])]
        uses = []
        if page == 'params':
            record = self.records[page].get(int(identifier))
            for number, value in browser.uses.get((owner, int(identifier)), []):
                uses.append({'key': number, 'key_name': record['name'], 'raw': value,
                             'type': field(record, 'type', 'int'),
                             'parsedKey': {'type': owner, 'id': number, 'text': self.records[owner][number]['name']},
                             'parsed': [browser.resolve(value, field(record, 'type', 'int'))]})
        return {'references': refs, 'uses': uses, 'candidates': candidates}

    def references(self, page, identifier):
        parts = [self.reference_part(page, identifier, owner) for owner in FILES]
        references = {(r['type'], r['id']):r for part in parts for r in part['references']}
        return {'references': [references[key] for key in sorted(references)],
                'uses': [row for part in parts for row in part['uses']]}

    def reference_counts(self, page):
        owners = [PARAM_PAGES[page]] if page in PARAM_PAGES else list(FILES)
        for owner in owners:
            if owner not in self.loaded:
                raise NeedPage(owner)
        browser = self.get_browser()
        class Ignore:
            def append(self, row):
                pass
            def add(self, row):
                pass
        class TargetReferences(defaultdict):
            def __getitem__(self, key):
                return super().__getitem__(key) if key[0] == page else Ignore()
        class SourceIds(set):
            def append(self, row):
                self.add(row[0])
        browser.refs = TargetReferences(set)
        browser.uses = defaultdict(Ignore)
        browser.field_uses = defaultdict(SourceIds if page in PARAM_PAGES else Ignore)
        self.reference_target = (page, None)
        try:
            for owner in owners:
                for record in self.records[owner].values():
                    browser.rows(owner, record)
        finally:
            self.reference_target = None
        if page in PARAM_PAGES:
            counts = {key: len(ids) for (owner, key), ids in browser.field_uses.items()}
        else:
            counts = {number: len(browser.refs.get((page, number), ())) for number in browser.records[page]}
        return {'version': 1, 'page': page, 'records': len(counts), 'counts': counts}

    def chunk(self, page, number):
        first = int(number) * 128
        result = {}
        records = self.get_browser().records.get(page, {})
        for identifier in sorted(records):
            if first <= identifier < first + 128:
                result[str(identifier)] = self.detail(page, identifier)
        return result

    def query(self, operation, page, identifier=''):
        try:
            if operation == 'reference-part':
                if isinstance(identifier, str):
                    identifier = json.loads(identifier)
                result = self.reference_part(page, identifier['id'], identifier['source'])
            elif operation == 'reference-counts':
                result = self.reference_counts(page)
            else:
                result = getattr(self, operation)(page) if operation in ('index', 'count') else getattr(self, operation)(page, identifier)
            return json.dumps({'data': result}, ensure_ascii=False)
        except NeedPage as error:
            return json.dumps({'need': str(error)})
        except NeedSymbol as error:
            return json.dumps({'symbol': str(error)})
        except NeedRecord as error:
            return json.dumps({'record': {'page': error.page, 'id': error.identifier}})


session = Session()
