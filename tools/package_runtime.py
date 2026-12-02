"""Package interface, parser code and generated metadata without upstream requests."""
import argparse
import ast
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / 'frontend'
DEFAULT_METADATA = ROOT / '.cache' / 'runtime-metadata'
METADATA_DIRECTORIES = ('config-index', 'reference-counts', 'reference-index', 'prepared-views', 'changes')
GENERATED_NAMES = (*METADATA_DIRECTORIES, 'runtime-counts.json')
EXPORTS = {'REPO', 'FILES', 'PARAM_PAGES', 'FIELD_PAGES', 'LOOKUP_PAGES', 'TYPE_PAGES',
           'DISPLAY_FIELDS', 'CHUNK_SIZE', 'SYMBOL_FILES', 'parse_dump', 'split_values',
           'unquote', 'field', 'BrowserData'}


def package(output, metadata_dir=None):
    output = Path(output).resolve()
    metadata = Path(metadata_dir if metadata_dir is not None else DEFAULT_METADATA).resolve()
    if output == ROOT or ROOT.is_relative_to(output):
        raise ValueError('Output must be a dedicated build directory')
    if output == metadata or output.is_relative_to(metadata) or metadata.is_relative_to(output):
        raise ValueError('Output and metadata must be separate directories')
    if output.exists() and not (output / '.runtime-output').exists():
        # A legacy dist may contain hundreds of MiB; keep it intact and require a dedicated output.
        if any(output.iterdir()):
            raise ValueError(f'{output} is not a runtime output directory. Choose --output dist-runtime.')
    output.mkdir(parents=True, exist_ok=True)
    (output / '.runtime-output').write_text('runtime code only\n')
    # Replace generated directories so removed snapshots and old prepared views
    # cannot leak into a later deployment. Only clean this marked build output.
    for name in GENERATED_NAMES:
        path = output / name
        if not path.resolve().is_relative_to(output):
            raise ValueError(f'Generated output escapes the build directory: {path}')
        if path.is_dir():
            shutil.rmtree(path)
        else:
            path.unlink(missing_ok=True)
    for path in FRONTEND.iterdir():
        if path.name in GENERATED_NAMES:
            continue
        if path.is_dir():
            shutil.copytree(path, output / path.name, dirs_exist_ok=True)
        else:
            shutil.copy2(path, output / path.name)
    for name in METADATA_DIRECTORIES:
        path = metadata / name
        if path.is_dir():
            shutil.copytree(path, output / name)
    summary = metadata / 'runtime-counts.json'
    if summary.is_file():
        shutil.copy2(summary, output / summary.name)
    package_parser(output / 'runtime')
    (output / 'runtime-enabled.js').write_text('window.RS3_RUNTIME = true;\n', encoding='utf-8')
    return output


def package_parser(output):
    output = Path(output)
    parser_dir = output / 'builder'
    parser_dir.mkdir(parents=True, exist_ok=True)
    for name in ('__init__.py', 'field_types.py', 'achievement_values.py', 'quickchat_values.py', 'extra_configs.py'):
        shutil.copy2(ROOT / 'builder' / name, parser_dir / name)
    source = (ROOT / 'builder' / 'build.py').read_text(encoding='utf-8')
    declarations = []
    for node in ast.parse(source).body:
        names = {target.id for target in node.targets if isinstance(target, ast.Name)} if isinstance(node, ast.Assign) else {getattr(node, 'name', '')}
        if names & EXPORTS:
            declarations.append(ast.get_source_segment(source, node))
    imports = ('import re\nfrom collections import defaultdict\n'
               'from .field_types import native_field_type\n'
               'from .achievement_values import achievement_value\n'
               'from .quickchat_values import phrase_value\n'
               'from .extra_configs import PREVIEW_KEYS, native_values\n')
    (parser_dir / 'build.py').write_text(imports + '\n\n'.join(declarations), encoding='utf-8')
    shutil.copy2(ROOT / 'runtime' / 'browser.py', output / 'browser.py')
    package_comparison(output)


def package_comparison(output):
    """Share the comparison engine without shipping its network/CLI entry points."""
    history = output / 'history'
    history.mkdir(parents=True, exist_ok=True)
    for name in ('__init__.py', 'normalization.py', 'normalization_fields.py', 'normalization_extra_fields.py', 'asset_names.py'):
        shutil.copy2(ROOT / 'history' / name, history / name)
    names = {'HEADER', 'SECTION', 'NAME_FIELDS', 'CachePagesError', 'Record',
             'parse_dump', 'id_key', 'record_data', 'compare_records'}
    source = (ROOT / 'history/generator.py').read_text(encoding='utf-8')
    declarations = []
    for node in ast.parse(source).body:
        defined = {target.id for target in node.targets if isinstance(target, ast.Name)} if isinstance(node, ast.Assign) else {getattr(node, 'name', '')}
        if defined & names:
            # ast.get_source_segment excludes decorators.
            declarations.append(('@dataclass(frozen=True)\n' if isinstance(node, ast.ClassDef) and node.name == 'Record' else '') + ast.get_source_segment(source, node))
    imports = ('from __future__ import annotations\nimport re\nfrom collections import defaultdict\n'
               'from dataclasses import dataclass\nfrom typing import Iterable\n'
               'from .normalization import ReferenceIndex, normalized_changes, export_id\n')
    (history / 'engine.py').write_text(imports + '\n\n'.join(declarations), encoding='utf-8')
    source = (ROOT / 'builder/history.py').read_text(encoding='utf-8')
    declarations = [ast.get_source_segment(source, node) for node in ast.parse(source).body
                    if isinstance(node, ast.FunctionDef) and node.name in {'record_id', 'compact_record'}]
    (output / 'builder/history.py').write_text('\n\n'.join(declarations), encoding='utf-8')
    shutil.copy2(ROOT / 'builder/history_values.py', output / 'builder/history_values.py')
    shutil.copy2(ROOT / 'runtime/changes.py', output / 'changes.py')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'dist-runtime')
    parser.add_argument('--metadata-dir', type=Path, default=DEFAULT_METADATA,
                        help='Generated listing/count metadata (default: .cache/runtime-metadata)')
    args = parser.parse_args()
    output = package(args.output, args.metadata_dir)
    size = sum(p.stat().st_size for p in output.rglob('*') if p.is_file())
    print(f'Runtime site: {output} ({size:,} bytes; assets remain upstream)')
