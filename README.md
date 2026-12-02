# RS3 cache config viewer

A static interface for streaming the latest published RS3 configs, sprites and recorded audio, with separately loaded historical data. Config definitions come from [Joshua-F/rs3-dumps](https://github.com/Joshua-F/rs3-dumps), asset/history metadata from archive.rsprox.net, and recording bytes directly from OpenRS2.

## Run

Python 3.11 or newer packages and serves the interface. Packaging makes no upstream requests and bundles generated listing, field-search, view and reference metadata. Asset bytes remain upstream. No API keys, backend database or Node build is required.

From this folder:

```powershell
python tools/package_runtime.py
python tools/serve.py
```

To include the **Changes** explorer, publish the retained comparison index before packaging (no upstream requests):

```powershell
python -m tools.change_index
python tools/package_runtime.py
```

**Changes** (`index.html?type=changes`) compares exact supported snapshots, including same-day variants. The From/To selectors show snapshot titles without commit IDs; matching saved pairs automatically use their precomputed comparison. These pairs show summary counts immediately and load compressed config-type objects on demand without starting Python. Filter by config type, addition/removal/modification, changed native field or individual parameter, and record name/ID. Results show 100 records per page, with lazy field tables, Raw/Parsed values and links to the current record and its history. Filters and endpoint commit identities are preserved in the URL. Added/removed records expose all explicit fields. The initial empty-baseline inventory is not presented as an observed update.

Any two snapshots connected by retained comparison coverage can also be selected. A revision-wide index identifies candidate IDs; a separate Pyodide worker then compares their actual endpoint definitions using the CLI's semantic normalization, snapshot-specific symbols and historical material/font names. Reverted intermediate changes disappear, record lifecycles compare by endpoint presence, and reference reassignment remains visible even when raw text matches. The first uncached comparison fetches the endpoint file catalogues from GitHub's public API, historical symbols, necessary reference headers and selected config dumps. It reads only the config/symbol directories, loads the two snapshots in parallel with bounded requests, and deduplicates identical Git blobs. Only complete candidate records enter Python, reducing WebAssembly scans and working memory. Prepared reference indexes persist per snapshot and parser-source version, so overlapping comparisons can reuse them across navigation and reloads. Verified source blobs up to 8 MiB are also cached, with a separate 32 MiB memory limit. Large uncached comparisons can still require substantial traffic; narrowing the config type reduces comparison work. Results are cached by endpoint commits and candidate-publication identity. Navigation cancels the worker. Missing inputs, incomplete catalogues, public API limits and per-type coverage gaps are reported explicitly; they are never treated as an empty comparison. This mode remains entirely static-hosted and needs no API keys or backend.

The index is generated from `history/manifest.json` and its checksum-verified reports, independently of the live upstream timeline publication. Refresh retained history with `python -m pipeline.refresh` when newer snapshots are needed, then rerun `python -m tools.change_index` and package. The deployment workflow generates missing comparisons through the exact snapshot selected by its current-cache summary before publishing the index. Legacy generated builds also include the explorer unless built with `--no-history`.

Open **http://127.0.0.1:8000/**. Builds discover the latest published live snapshot from the revalidated `dumps/rs3/index.json` catalogue, independently of the historical viewer publication. Deployment selects that revision once for all config metadata and the Changes index. The browser uses the deployed summary's exact snapshot when present in the live catalogue, keeping definitions and prepared indexes consistent until the next deployment. There is no cache selector. Config types, typed dependencies and symbol tables load as needed. Navigation retains the worker and loaded collections. Incoming references appear progressively as each collection is checked; only candidate fields go through the typed parser. Definitions, listings, histories and reference results are cached in IndexedDB against their immutable snapshot/publication identities, with an in-memory fallback. A first reference lookup still needs its source collections; completed lookups are reused across visits and reloads. The browser's HTTP cache reuses immutable sources.

Config listings use compressed, snapshot-specific metadata and render without starting Python or downloading a config dump. Detail pages fetch the requested record with a verified byte-range request to the immutable upstream dump. Linked config names and previews come from metadata, so resolving a link does not require downloading that target collection. Parameter definitions and database schemas remain small on-demand dependencies. The current sequence listing is about 440 KB compressed, compared with its 53 MB source dump.

The existing Python value parsers run in a dedicated worker through **Pyodide 0.27.7**, loaded from jsDelivr. This keeps typed links, tuple parsing, achievement requirements and Quick Chat behaviour shared with the legacy builder. The parser warms in the background after a config listing opens. A direct first visit to a record can still incur WebAssembly startup. Sprite and recorded-audio pages do not need that runtime unless an audio container requires BZip2 decompression. A modern browser with WebAssembly, workers, streaming fetch, DecompressionStream, canvas and Web Audio is required.

The **Sprites**, **Sounds**, **Recordings** and **Jingles** links browse published assets for the exact same OpenRS2 cache ID. Asset publication can lag behind new config dumps: unavailable asset categories are recorded explicitly and their counts omitted, so they neither block config deployment nor substitute assets from an older cache. Sprites support palette/alpha and truecolour formats, frames, and identity-linked historical previews. Audio streams verified Ogg chunks from OpenRS2, with play/pause, five-second skips in either direction, a seek bar, elapsed/total time and volume control for both current and historical recordings. It does not autoplay. “Recordings” lists the publisher's recording catalogue, which includes sources beyond named music tracks. MIDI/synth rendering, model rendering and map rendering are not included in this runtime asset layer.

Sprite detail previews and merged atlases include **Pixel zoom** (Fit or 1×–16×), checkerboard/dark/light/black/custom backgrounds, and a pixel inspector with hexadecimal RGBA, alpha and canvas coordinates. Pixel coordinates appear as text. Move over the image or focus it and use the arrow keys to inspect pixels. Scaled sheets explicitly report preview pixels. **Export PNG** always downloads the selected frame or sheet at its native pixel dimensions with transparency; individual frames retain their original canvas and offsets, including fully transparent frames. Background and zoom settings affect only inspection. For downsampled sheets and atlases, the same export action regenerates the original pixels and layout. Native sheets are limited to 32,767 pixels per side and 67,108,864 total pixels; larger requests show an error and can be exported as individual frames. Historical preview cards offer the same native PNG export at the bottom-right, alongside the image dimensions. Downloads use that revision’s pixels and include its cache and sprite identity in the filename; missing frames and absent revisions cannot be exported.

Config history reads every published event for the record from range-addressed timeline packs; it does not replay all caches locally. It uses the original styled history renderer, with word-level highlights, field labels and Raw/Parsed controls. Parsed streamed history conservatively decodes quoted text without resolving old names against today's definitions. Sprite and recording history use the publisher's identity rules, including reassignments and coverage boundaries. Missing historical inputs are reported as unavailable rather than as removals. Enable **Include historical IDs** on a config listing to discover IDs absent from the latest cache. These entries open their published timelines; archived display names are not guessed from current data. Coverage is limited by upstream publications; it is not a promise that every OpenRS2 snapshot has already been indexed.

`dist-runtime/` contains the frontend, parser source and generated metadata, including raw fields in bounded search objects. Asset bytes remain upstream. Each visit fetches only the relevant metadata files and records; advanced queries scan the selected types' search objects. Publish that directory on an ordinary static host. The latest snapshot means the latest live snapshot in the upstream **published dump catalogue**, so unsupported/unpublished snapshots are not silently substituted. A cache without published seek/listing metadata uses the full-stream fallback until metadata is refreshed.

The index and Browse dropdown include configs and assets together. Index counts use `frontend/runtime-counts.json` only when its revision matches the active snapshot. Asset counts also match their publication versions. When no matching summary is available, counts load progressively from the active source collections and are cached for reuse; counting skips typed dependency/reference parsing. The small bundled summary contains counts and the deployed revision, and requires no dump build during packaging. A first visit without matching counts can take longer while they are calculated.

Config tables load their reference counts from compressed, snapshot-specific summaries in `frontend/reference-counts/`. Each table needs one small count file, fetched alongside its definition index; zero counts, numeric sorting and the Referenced records filter remain available. Summaries are checksum-checked and cached across visits. The initial summaries cover all 36 config tables and total about 140 KB compressed. Definitions, history and media still stream independently.

Refresh summaries before publishing a new cache revision:

```powershell
python -m tools.reference_counts --latest --summary frontend/runtime-counts.json
python -m tools.config_index --latest
python tools/package_runtime.py
```

These commands index typed references and create listing/byte-offset metadata when missing, without generating definition pages or history. Existing generated reference indexes can instead be exported with `python -m tools.reference_counts --site dist`. The deployment workflow runs both metadata refreshes automatically. If upstream publishes a newer cache before refreshed metadata is deployed, the browser can stream the source collections and calculate counts; this first fallback is slower. Counts and offsets from another revision are never substituted. Background full reference scans can coexist with foreground record ranges; records are not held behind a running collection download. A verified zero incoming-reference count avoids a scan altogether.

## Runtime verification

```powershell
python -m unittest discover -s tests -v
npm install --prefix .cache/runtime-check --no-save --ignore-scripts pyodide@0.27.7 jsdom@29.1.1 fake-indexeddb@6.2.8
node --test tests/test_runtime.mjs tests/test_runtime_dom.cjs tests/test_search.mjs tests/test_changes.mjs
# Include live checks against upstream metadata, sprites, audio and config data:
$env:RS3_LIVE_TEST = '1'
node --test tests/test_runtime.mjs
```

These checks cover snapshot binding, checksums, same-day historical events, removed records, sprite decoding, UTF-8 streaming, on-demand dependencies, real WebAssembly parser execution, reference filtering, persistent result reuse, foreground navigation during reference downloads and the original history/reference formatting. The existing generated-data renderer checks remain available below.

## Legacy generated-data builds

The original offline workflow is retained for comparison and existing integrations:

```powershell
python -m pipeline.build
python tools/serve.py --directory dist
```

The first build downloads approximately 190 MB of text dumps. Builds resolve `master` to one commit before downloading, cache files under `.cache/<commit>/`, and record the commit and SHA-256 hashes in `dist/data/manifest.json`. Running the build again checks for a newer commit and reuses downloads for the selected commit. Data is fetched during the build; browsing does not call GitHub. Detail chunks are written incrementally, and native field usage is collected only for types that have field browsers, keeping large animation dumps from retaining unused data.

Pin a revision for a reproducible build, use local dumps, or select another port:

```powershell
python -m builder.build --ref d215783ad35d9c7ff2e6d3562ebfd0a0abbde916
python -m builder.build --dump-dir C:/cache/config
python tools/serve.py --port 8080
```

Local input requires `dump.param`, `dump.struct`, `dump.enum`, `dump.obj`, `dump.npc`, `dump.loc`, `dump.cursor`, `dump.quest`, `dump.achievement`, `dump.inv`, `dump.idk`, `dump.dbtable`, `dump.dbrow`, `dump.varbit`, `dump.quickchatcat`, and `dump.quickchatphrase`.

It also requires `dump.varp`, `dump.mel`, `dump.msi`, `dump.bas`, `dump.seq`, `dump.spot`, `dump.hitmark`, and `dump.headbar` for the additional config types below.

## Repository layout

```text
builder/             Viewer importer, parsers, and generated site data
pipeline/            Incremental history refresh and coordinated builds
frontend/            HTML, JavaScript, CSS, and display labels
history/             Comparison engine, CLI, and reference normalization
  manifest.json      Retained comparison index
  reports/           Compact revision comparisons used by builds
tests/               Viewer, history, pipeline, and frontend checks
  comparisons/       Comparison engine regression tests
tools/               Local preview server
.github/workflows/   GitHub Pages build and deployment
```

Run the commands in this README from the repository root. Builds copy `frontend/` assets into the root of `dist/`, so published URLs keep the same format. Generated `dist/` output and the `.cache/` download/test cache stay at the repository root and are ignored by Git.

## GitHub Pages

The deployment workflow runs manually through **Actions → Package and deploy streaming cache viewer → Run workflow**. It tests the code, refreshes missing reference-count and listing/seek metadata for the latest published revision, generates missing historical comparisons through that selected snapshot, packages `dist-runtime/`, checks the browser transports/parser, and uploads the static interface. Missing metadata requires downloading the current text dumps for indexing; both metadata refreshes reuse those files. New comparisons require their historical inputs and use the workflow's read-only GitHub token for API requests. Generated comparison reports are included in the deployed Changes index; the workflow generates no definition pages and commits no history. Only default-branch runs deploy.

1. Place this folder's source files and `.github/workflows/deploy-pages.yml` in your repository. If the viewer is in a subdirectory, set the workflow's `PROJECT_DIR` accordingly.
2. In **Settings → Pages → Build and deployment**, select **GitHub Actions**.
3. Run the deployment workflow. It reports the site URL.

Relative interface/parser URLs support repository Pages and custom-domain sites. Remote cache requests go directly to the public upstream services. No personal access token is needed.

## Viewer

- **Search** in the header searches names, display text, IDs and listing metadata across configs and assets, with results grouped by type. **Advanced** opens field conditions: field/parameter existence, equality, substring matching, numeric comparisons and inclusive ranges. Combine up to 30 conditions with **All conditions** or **Any condition**, optionally restrict the type, and share the resulting URL. Each result identifies matching fields and values; result groups reveal 100 records at a time. Text search terms must all occur in a record's listing metadata.
- Field queries use exact dump field names (`cost`, `model`, etc.); `id` and `dump_name` also work. Parameter conditions accept the CS2 parameter ID or symbolic name and inspect attached `param=` values. Equality compares unquoted text case sensitively or equivalent numeric values; Contains ignores case. Numeric queries accept finite decimal/scientific values and exclude empty or nonnumeric fields. Repeated fields match when any occurrence satisfies each condition. Asset field queries use published listing metadata (for example `width`, `frames`, `available`), without fetching media bytes. Search covers current records. Unavailable type searches are reported explicitly alongside completed groups.
- Compact field-search objects are published by `python -m tools.config_index --latest` and checked against the active revision and checksums. Older metadata falls back to streaming that revision's raw dump for field queries. Name/ID search needs only listings; it does not start Python, scan references or fetch definitions. Legacy generated builds support the same search using their local source config chunks.
- The original categories, Scenery, Cursors, Quick Chat, and the additional config types below have search, sorting, record filters, and pagination. Scenery comes from `dump.loc` and uses `index.html?type=scenery&id=ID`; its native fields use `type=scenery_params`. Cursors come from `dump.cursor`, with `type=cursors` and `type=cursor_params`.
- Quick Chat categories (`type=quickchatcategories`) and phrases (`type=quickchatphrases`) come from `dump.quickchatcat` and `dump.quickchatphrase`. Listings show searchable/sortable descriptions or phrase text alongside dump names. Category entries link to subcategories and phrases, with printable shortcut keys shown alongside their numeric codes. Phrases link to automatic responses, and all these relationships have incoming references.
- Quick Chat templates retain their commands as text. Supported command arguments resolve to enums, varbits, player variables, and skill symbol IDs, with reverse references to linked configs. Unknown commands remain literal text; player-specific values are not evaluated. Shared parameters and database/enum values typed as `chatcat` or `chatphrase` link to the new records.
- Player variables (`type=varplayers`, `dump.varp`), map elements (`mapelements`, `dump.mel`), map scene icons (`mapsceneicons`, `dump.msi`), animation sets (`animationsets`, `dump.bas`), animation sequences (`sequences`, `dump.seq`), spot effects (`spoteffects`, `dump.spot`), hitsplats (`hitsplats`, `dump.hitmark`), and health bars (`healthbars`, `dump.headbar`) have list/detail pages, search, sorting, pagination, source configs, and incoming references.
- Map elements, map scene icons, hitsplats, and health bars show available sprite previews in details and links. Sprite names resolve through the pinned graphic symbols, including quoted names with commas. All graphic component fields remain available in the config table. Morph targets and unambiguous variable conditions link to their configs.
- NPC animation sets and map elements, scenery animations and map icons, player-domain varbit base variables, achievement/quest variable requirements, and Quick Chat variable placeholders link to the new types. Animation sets link to idle/walk/run sequences, spot effects link to sequences, and sequence held-item overrides link to items. Frame IDs, delays, keyframe ranges, weights, and sound settings retain their raw values and declared types. These pages browse definitions; animation playback and model rendering require separate assets/rendering support.
- Cursor detail pages show graphic previews and hotspot X/Y coordinates. Item, NPC and scenery cursor fields link to cursor records; shared parameters, enum entries and database columns typed as cursors also resolve. Cursor pages show the incoming references.
- Large reference groups show 250 entries at a time, with `Show more` to reveal the next batch, so commonly used cursors remain responsive.
- Links to cursor records show the cursor graphic before the link, including parsed fields, parameter usage tables, enum entries, and references. Graphics are resolved from the small cursor index and load lazily.
- Links to individual structs, database rows, achievements, enums, quests, and NPCs include Chisel's matching `*-icon.png` markers before the text throughout the viewer, at their native 11×11 size.
- Parsed item references show a 32×32 item sprite before the link, including plain `obj` fields and item/quantity tuples.
- A grouped, labelled config selector and breadcrumbs for the current collection/entry. Detail pages have a single `Browse all` action in the header instead of separate quick links and a repeated list button.
- Original numeric config URLs, such as `index.html?type=structs&id=0`.
- Config detail pages include dated History entries with before/after field values, added/removed events, and links to compare the source commits. A Raw/Parsed toggle switches both value columns together. Removed configs remain accessible by their numeric detail URL when imported history exists. History is separate from current incoming references.
- Parameter types, defaults, usage values, and links to source configs.
- Parameter definition fields, including type, default, and automatic-disable flags, use the same metadata layout as enums above the usage table. Parsed defaults retain links and icons; usage records remain in their table.
- Shared `key_name` and `type` values appear once as metadata instead of repeated columns. Parameter/field pages show them beneath the title; other detail tables show them above the table. Columns are assessed independently across all rows, including later pagination pages. Inventory detail tables and attached CS2 params tables always retain both columns, including single-field inventories and single-parameter tables.
- Separate native fields and `cs2 params` sections on entity pages. These attached parameters are distinct from the incoming links listed under References.
- Enum keys and values resolved according to their declared types.
- Enum detail pages show input type, output type, and any explicit default above the entries table. Defaults retain parsed links and icons; raw values remain available in tooltips and source config. Entry counts and pagination exclude these definition fields.
- Database table pages show their records in a table with typed column headings and links to each row. Repeated values use separate, bordered table rows, with shared cells spanning the entries; `obj, int` and `dbrow, int` values show a linked item/row with its icon and an aligned quantity, on table and row detail pages. Missing explicit values show `null` in darker cells, matching Chisel; defaults remain in the definitions above. Records load in pages of 100, reusing downloaded chunks.
- Inventory `stockN` and item `countN` rows retain the config table layout, with `parsed_val` split into an item sprite/link and a separate quantity column. This also applies to their field usage pages. Unresolved item references remain text without an icon; unavailable icon images are hidden.
- Achievement requirement tables with linked varbits, quest/achievement requirements, prerequisite groups, bit tests, and reverse references. Repeated requirements are grouped into one parsed table while all raw tuples remain visible.
- Parsed achievement descriptions, category IDs, and sprite previews, resolved from the dump repository's symbol files.
- Repeated fields, quoted tuple values, and source config text preserved.
- Original dark table colours, including named and empty records.
- The `p s l b` shortcuts appear only on item, NPC, achievement, scenery, quest, and struct detail pages. Items, NPCs, and scenery also have an `m` shortcut that opens MRID, MRND, or MROD respectively. `p` opens the wiki page, `s` searches its name, `l` uses wiki ID lookup with name fallback, and `b` looks up the ID in the corresponding Wiki Bucket (`item_id`, `npc_id`, `achievement_id`, `object_id`, `quest_id`, or `struct_id`). All links open in a new tab. Other config pages retain available sprite previews without shortcut links.

The `*_params` categories browse native config fields (`name`, `model`, etc.). The text dumps use symbolic field names rather than the numeric opcodes in the original viewer, so these URLs use names, e.g. `index.html?type=item_params&id=name`. Shared `param=…` entries belong to `params`, where their numeric IDs are retained.

`raw_val` means the literal value from the text dump, which can already be a symbolic name. Parsed values link to supported configs and decode coordinates and achievement requirements. References include shared parameters, enum keys/values/defaults, database data, achievement requirements, scenery morphs, and supported native relationship fields. Shared parameters, enums and database columns with type `loc` resolve to scenery. NPC and scenery `quest[]` fields link each quest in the list, including their field usage pages and incoming quest references; unambiguous scenery varbit references also link to their configs. Attached `cs2 params` are imported from `param=…` entries; references from CS2 script source code are not imported. Item icons and resolved sprite previews load from Chisel; model assets and remaining special derived interpretations from the original generator are not imported. RuneScape markup is displayed as text.

Normal builds download `symbols/graphic.sym`, `category.sym`, `stat.sym`, and `varp.sym` from the same pinned dump commit. These map readable names to numeric sprite/category/skill/variable IDs without Sheets. Local builds can supply them in a `symbols` folder inside or next to the dump directory, or with `--symbols-dir PATH`. Without symbols, names remain visible and varbits still link using `dump.varbit`; unavailable sprite previews and numeric symbol IDs remain text. Graphic image availability depends on Chisel's hosted cache version.

`key_name` displays human-readable labels on entity and usage tables, compared with Chisel's native field and parameter labels. Local overrides in `frontend/key_labels.json` expand abbreviations, model/action/colour slot names, and compound fields; remaining parameter names have underscores and camel case separated and common abbreviations expanded. The raw column, links, source config, and generated data retain canonical dump keys. Hover over a display label to see its original key. For 46 otherwise unnamed parameters, the local label file includes named aliases captured from Chisel; no label lookups or Sheets requests happen at runtime or during builds.

Native field types are defined locally in `field_types.py`, checked against the [dumper's config unpackers](https://github.com/zwyz/rs3-cache/tree/59b566a22a9ea537c26e99701837c2c5cce4871e/src/main/java/rs3/unpack/config). Shared parameter types come from `dump.param`, and database column types come from `dump.dbtable`. Types describe individual text fields, which can differ from the original viewer's grouped numeric opcodes. Unrecognised future fields show `unknown`; the importer does not infer a semantic type from the value or fetch definitions during a build.

Config names come directly from the `[config_name]` headings in the dump files. Numeric IDs come from their `// ID` comments, and shared parameter names and types come from `dump.param`. The importer uses these names to resolve links between configs; it makes no Google Sheets requests and uses no spreadsheet metadata.

## Legacy retained revision history

The comparison engine is bundled in `history/`; builds and deployment do not depend on a sibling checkout. From the repository root, update history and build in one command:

```powershell
python -m pipeline.build
# GitHub Pages format:
python -m pipeline.build --compress-json
```

To refresh only history, run `python -m pipeline.refresh`. It records the selected snapshot and input digests in `.cache/pipeline/state.json`. The lower-level `python -m builder.build` still builds using retained comparisons without generating new ones.

Existing external CachePages JSON reports can also be merged without changing that input directory:

```powershell
python -m builder.history --input ../CachePages/output
python -m builder.build
```

Commit `history/manifest.json` and the compressed files it references under `history/reports/`. New reports are merged by their exact before/after commit pair, preserving earlier comparisons. Reimporting an unchanged report is idempotent. Updated reports receive content-addressed filenames and the manifest is replaced atomically; a failed import leaves the previous manifest and its reports readable. Raw generated reports live temporarily under `.cache/reports/`; comparison downloads use `.cache/comparisons/`.

The retained backfill begins with the earliest available dated dump in December 2003. The viewer displays its actual available coverage from the manifest. An empty History section means no changes were recorded in those comparisons, not that a config has never changed. Builds pinned to a known snapshot SHA exclude later comparisons, including later snapshots on the same day. The build uses a temporary disk database and writes one history chunk at a time to handle the full backfill without retaining every event in memory.

Modified records use only the report's semantic field changes. Removed words, numbers and punctuation are highlighted in red; additions are highlighted in green, with shared text left unchanged. Repeated values are aligned before comparing their text. Missing fields, empty strings, literal `null`, and repeated values remain distinct. The **Raw/Parsed** toggle defaults to Raw and switches both before/after columns together, preserving expanded events and fields. Parsed mode uses the existing config parsers for tables, linked values, icons, quoted strings and coordinates, with highlighting applied to their displayed text. Hover over a parsed value to see its raw text. No separate reference labels are displayed in either mode.

Parsed history is captured during import using each side's snapshot context and explicitly recorded reference IDs. It does not look up old names in the current dump. Unsupported values, older history imports without parsed data, and names without recorded references remain text. Added/removed records have no resolved-reference metadata, so their parsed values decode supported formats without guessing links. All history entries start collapsed and render when opened. Large events reveal 100 fields at a time. Native `*_params` usage pages have no separate history; their owning configs do.

Use `--history-dir PATH` to build from another imported history directory, or `--no-history` to omit history. A checkout without a `history/manifest.json` also builds without history.

## Files and verification

`pipeline/` coordinates refresh and build. `history/` contains the bundled comparison generator, documented in [history/README.md](history/README.md). `builder/build.py` downloads, parses, and builds `dist`. The other `builder/` modules define native field types, achievement requirements, Quick Chat templates, additional relationships, and sprite preview priorities. `frontend/` contains the static site source and display labels. `tools/serve.py` serves only `dist`, bound to localhost. Any ordinary static host can also serve the contents of `dist`; opening HTML through `file://` will not work because the viewer fetches JSON. Tests live in `tests/`.

```powershell
python -m unittest discover -s tests -v
node --check frontend/structs.js
```

Tests cover sparse numeric IDs, repeated fields, quoted commas, typed references, database tuples, Quick Chat categories/responses/templates, and separation of native fields from shared parameters. They use temporary fixtures and can run before building any data. Node is optional for the viewer; the workflow uses Node 24 for frontend checks.

Optional DOM checks require generated `dist` data and jsdom as a test-only dependency. After building the site, run:

```powershell
npm install --prefix .cache/frontend-check --no-save --ignore-scripts jsdom@29.1.1
node tests/test_frontend.cjs --smoke
```

The smoke checks work with any dump revision. For the full snapshot regression suite, build the pinned revision shown above and run `node tests/test_frontend.cjs` without `--smoke`.
