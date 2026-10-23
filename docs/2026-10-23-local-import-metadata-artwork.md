# Local import metadata and artwork repair

23 October 2026; app remains v232. User approved fixing future imports and the
existing Puzo entries; explicitly cancelled merging or replacing the EPUBs.

## Root causes and repair

The restored scanner read filenames only, leaving missing authors and brace/ID
suffixes in titles. Exact text search did not match Mario Puzo against Puzo, Mario.
The cover hook still referenced a missing restoration-era /opt path. The earlier
version-pinned catalogue destination bug was already repaired separately.

Canonical drive-scan.mjs now batch-reads new local EPUB metadata through the
stdlib-only epub-import-metadata.py. Title/creator are preferred over filename
fallback. Author lifespan/reversed names and author/year title prefixes are
normalised. Existing catalogue rows and user corrections are untouched by scans.
Invalid or oversized package metadata falls back per book; source books are
opened read-only. Local entry URLs use the book API.

rr-cover-extract.py accepts explicit catalogue/map/cache environment paths,
retaining declared outer-cover precedence and original format handling. The
restored scanner's asynchronous hook invokes this source-owned extractor from
its installed helper directory with the active paths. No paid lookup or Drive
fetch is required for local EPUB metadata/artwork.

## Installation and recovery

Source ce99790; scoped backfill 36f800f/8e89d8e. Installer:
scripts/install-restored-import-fix.py CANDIDATE [--apply]. Candidate contains
drive-scan.mjs, epub-import-metadata.py, rr-cover-extract.py and hashes.json with
SHA256 for each. Dry-run validates hashes/syntax, Pillow and exact old hook before
any writes. Runtime helper backups:
~/app-restore/scanner-backups/embedded-imports-20261023T170207Z.

Only current New Imports entries matching author Mario Puzo were backfilled,
respecting explicit title/author corrections. Catalogue installer backed up the
prior live catalogue. Before/after rows, original EPUB hashes and reading-state
hash: ~/app-restore/import-audits/metadata-20261023T170253Z. 13 titles/authors and
covers now available. Only the collection's cached card artwork was typeset anew
using the established work/bulk/cover.py template (navy/gold); original overlapping
art is retained in the helper backup as puzo-collection-original-cover.jpg.
No EPUB or reading-state changes, confirmed by hashes after final repeat scan.

## Focused validation

- Four embedded metadata/integration/hook tests, three original cover tests and
  three scanner destination tests passed.
- Installed scanner and cover worker exercised together in isolated temporary
  data using a real source EPUB: correct metadata, JPEG, no duplicates, no source
  modification. No real catalogue installation from that test fixture.
- Actual repeat scan added zero and retained 9385 catalogue rows.
- LAN Chrome and WebKit: all 13 repaired imports appear in Mario Puzo search,
  all covers load, The Last Don opens, no page errors. Saved-state POSTs blocked.
- All 13 cover URLs returned JPEG HTTP200. Actual screenshot inspected.
- Authenticated public catalogue HTTP200 includes all 13 corrected entries.

Shared catalogue and cover API serve web/iOS/tvOS. No UI, reader, narration or
native binary changed; no device reinstall or blanket reader suite needed.
