"""Browser endpoint comparisons using the same normalization as the offline CLI."""
import json
from pathlib import Path

from history.engine import HEADER, compare_records, parse_dump
from history.normalization import ReferenceIndex
from history.asset_names import decode_asset_names
from builder.history import compact_record


class Comparison:
    def __init__(self):
        self.indexes = {side: ReferenceIndex() for side in ('before', 'after')}

    def symbols(self, side, kind, path):
        self.indexes[side].load_symbols(Path(path), kind)

    def config(self, side, kind, path):
        self.indexes[side].load_config(Path(path), kind)

    def has_names(self, side, kind):
        index = self.indexes[side]
        return bool(index.names.get(index.kind(kind)))

    def assets(self, side, kind, path):
        for identifier, name in decode_asset_names(Path(path).read_bytes()):
            self.indexes[side].add(kind, identifier, name)

    def dump_index(self, side):
        index = self.indexes[side]
        return json.dumps({'version': 1, **{name: getattr(index, name) for name in (
            'names', 'param_types', 'column_types', 'components', 'columns')}}, ensure_ascii=False)

    def restore_index(self, side, payload):
        value = json.loads(payload)
        fields = ('names', 'param_types', 'column_types', 'components', 'columns')
        if value.get('version') != 1 or any(not isinstance(value.get(name), dict) for name in fields):
            raise ValueError('Invalid cached reference index')
        index = ReferenceIndex()
        for name in ('names', 'components', 'columns'):
            if any(not isinstance(mapping, dict) for mapping in value[name].values()):
                raise ValueError('Invalid cached reference names')
            getattr(index, name).update(value[name])
        index.param_types = value['param_types']
        index.column_types = {key: tuple(types) for key, types in value['column_types'].items()}
        self.indexes[side] = index

    def compare(self, page, kind, before_path, after_path, identifiers):
        selected = {str(identifier) for identifier in json.loads(identifiers)}

        def records(path):
            if not path:
                return {}
            def lines():
                keep = False
                with open(path, encoding='utf-8-sig') as stream:
                    for line in stream:
                        match = HEADER.fullmatch(line.strip())
                        if match:
                            keep = match[1] in selected
                        if keep:
                            yield line
            return parse_dump(lines(), path)

        groups, _ = compare_records(kind, records(before_path), records(after_path),
                                    self.indexes['before'], self.indexes['after'])
        result = []
        for status in ('added', 'removed', 'modified'):
            for record in groups[status]:
                result.append({**compact_record(record, status, page), 'kind': status})
        return json.dumps(result, ensure_ascii=False)
