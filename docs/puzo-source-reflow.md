# Mario Puzo import reflow — 24 October 2026

User authorised extending the Dark Arena source repair to all recently imported
Puzo books. Baseline 2df53e1; web app remains v232. No app/native reader code,
dependencies, categories, metadata or cover-cache changes.

## Read-only inventory

`scripts/audit-puzo-reflow.py OUTPUT` downloads the 13 current New Imports EPUBs
by author Mario Puzo and records source hashes and layout profiles. The ten
other standalone titles do not share the damaged Word11 layout and remain
byte-identical. Ordinary publisher font ratios, chapter headings, illustrations,
scene breaks, tables and div-based prose must not be blanket-normalised.

## Scoped repairs

`scripts/repair-puzo-reflow.py OUTPUT` processes only explicit inspected members:

- The Last Don: nine prose files, 1326 clear mid-sentence joins, 9547 empty Word
  spacer paragraphs removed, its owning stylesheet repaired.
- Complete Works: its Last Don and Dark Arena sections only; 17 prose files,
  2175 joins, 15851 spacers removed, their two owning stylesheets repaired.
  All other constituent books, book-level/chapter TOCs and artwork untouched.
- Individual Dark Arena: stylesheet-only follow-up. A leading CSS namespace
  declaration had hidden the first MsoNormal rule from the earlier repair.
  Correct that owner; do not run paragraph joining again on already-repaired prose.

The repair verifies all non-whitespace prose characters/punctuation, IDs, hrefs
and image sources. ZIP ordering and unaffected members are retained byte-for-byte,
including navigation/package/cover files. Existing output is never overwritten.
No runtime style patches, new renderer paths or general import heuristics.

`scripts/install-puzo-reflow.py STAGING` checks all 13 original hashes and the
three exact candidates, validates ZIPs, backs up changed originals/catalogue/state,
replaces files atomically and updates only their catalogue modified timestamps
through the existing installer. On failure it restores changed EPUBs/catalogue.
Unchanged books and saved reading-state hashes are verified after installation.

## Focused validation/checkpoint

Seven regression tests cover continuation/anchors, finished paragraphs/images,
CSS ownership and namespaces, explicit member scope, unknown conversions and
CSS-only repairs. `scripts/check-puzo-reflow.mjs OUTPUT` uses the real reader's
A+ controls at 393×852, intercepts all reading-state writes and checks actual
font growth, rewrapping, fixed viewport and no prose clipping/zoom/transform.
WebKit covers all imports; Chromium also covers the changed books/sections.
The selected document must actually load; timing allows the existing 1.5s book
font-normalisation interval to settle before asserting computed font sizes.

Candidate/live results and screenshots are in the dated local puzo-reflow
artifact folder. Completed: 18 candidate checks (WebKit all13, with two collection
sections; Chromium changed files/sections) and eight post-install live checks
passed. Screenshots inspected. All three authenticated public downloads match
the exact tested hashes. Catalogue retains9385 entries and service is healthy.
All ten unaffected EPUB hashes and saved reading-state hash remained unchanged.

Pi backup/receipt:
`/home/anujjha1989/app-restore/book-repair-backups/puzo-reflow-20261024T080641Z`

Installed SHA256 values:

| Book | SHA256 |
| --- | --- |
| Complete Works | `fae76bd4fc3f122cff9aa7fc3ea2ed22ea540af3bb80003136a210ffb09a03e2` |
| Dark Arena | `462417b7b4501407178d57de16f03cd6a0918742567cd593bc7cd97c2c8714cd` |
| Last Don | `50e0b2fa8843f78d6ad69352504457142e09bea75cb724334b6e52be82b970b7` |

Rollback: restore the three ID-named original EPUBs from this backup to their
unchanged local-files.json mappings, restore its catalog.json to the active
release's site/catalog.json, then restart the home-books user service and check
health/hashes. Never restore library-state.json over newer reading history.

Native apps use the same source files; catalogue modified timestamps invalidate
cached downloads. No native reinstall needed. Physical iPhone/TV checks are not
part of this source-only repair. Reopen an already-open book. Precise CFIs/page
numbers may move when source paragraph structure changes; stored progress is
not rewritten.
