# Safe automatic import reflow checks

24 October 2026. User approved safe auto-repair plus review warnings. App remains
v232: no UI bundle, native app, reader or narration change.

## Behaviour

Sync new additions opts into `epub-layout-check.py` before new EPUB rows are
published. Existing catalogue IDs are skipped. Full catalogue rebuild does not
opt in: it starts with an empty catalogue and must not rewrite existing books.
Other formats are unchanged.

The recognised repair family is the inspected Word11/Calibre print-line layout:
at least 20 MsoNormal variants, matching nested font ratios and point-based print
margins, at least 200 paragraphs, 100 empty spacers, 35% spacer ratio and at least
five/2% clear continuation fragments. All substantial documents sharing the
stylesheet must match. Fixed-layout books, poetry/scripts metadata, tables,
preformatted text, SVG, inline geometry/font rules and unfamiliar mixed content
are not automatically repaired. Bounded archive/member/XML sizes, entity guards,
duplicate/path checks and a scanner subprocess deadline limit inspection cost.
This detects a known defect family, not every possible EPUB formatting issue.

The repair is owned by one shared `epub-word-reflow.py`, also used by the manual
Dark Arena/Puzo tools. No runtime override, appended stylesheet or second repair
implementation. It joins only clear lowercase mid-sentence continuations,
removes Word spacer paragraphs and edits the existing owning CSS rules.

Before replacement, verify all wording/punctuation characters, IDs, hrefs/image
sources and byte-identical unchanged ZIP members (including navigation/package
and artwork). Keep a hash-verified original outside the library, create/validate
a temporary EPUB, then atomically replace the source. A validation failure leaves
the original intact; a post-replacement/receipt failure restores it. Repair
timestamps flow into the new catalogue row for native cache invalidation.

The existing sync message reports checked/repaired/review counts and names/reasons
for up to three review items. All results persist in scan reports, including when
a later no-op sync replaces the latest summary. No paid API/network lookup.

## Storage, installation and recovery

Runtime helpers: `~/app-restore/scanner/{drive-scan.mjs,epub-layout-check.py,epub-word-reflow.py}`.
Original EPUBs, hash receipts and reports: `~/app-restore/data/home-books/import-originals/`.
Reports are in its `reports/` subfolder; current summary remains
`~/app-restore/scanner/catalog-sync-summary.json`.

Installed using `scripts/install-import-reflow.py`, which validates candidate
hashes/syntax/lxml, holds the scanner lock, checks the old scanner hash and exact
incremental/completion hooks, backs up then atomically installs. Dependency lxml
was already installed (5.4.0); no dependency installation or server restart.
Runtime backup: `~/app-restore/scanner-backups/auto-reflow-20261024T090000Z`.
Restore its original drive-scan.mjs and rr-catalog-rebuild.sh to disable the
feature. The receipt identifies the two newly installed helpers. Do not restore
reading-state data or reverse previously validated EPUB repairs as part of helper
rollback. Original EPUB recovery is per hash-named backup, preserving current
reading history.

Canonical source retains the general Pi runner; the restored Pi uses user-service
paths. The source-owned guarded installer applies the same two hook changes to
that restored runner without overwriting its environment-specific paths.

## Verification

- Eight new checks: backup/integrity/idempotency, clean/fixed/mixed/poetry handling,
  validation failure, post-replacement rollback, invalid-file isolation, archive
  guards, opt-in/new-only scanner integration and guarded runner hook.
- Existing four Dark Arena, three Puzo, four import metadata and one incremental
  scanner tests pass (20 total).
- Real damaged Last Don run through staged and installed helpers in disposable
  data produces SHA256 `50e0b2fa8843f78d6ad69352504457142e09bea75cb724334b6e52be82b970b7`,
  exactly the browser-tested repaired candidate. Existing/clean books unchanged,
  fixed-layout fixture flagged, original backup verified, repeat sync zero.
- Real incremental request through the app API completed ready/no additions;
  real catalogue and reading-state hashes unchanged, 9385 catalogue entries.
- Service health and public authenticated health checked after install. The
  public `/api/settings` path returns the app HTML, not a settings JSON API;
  it is not counted as a settings-flow check.

No native rebuild/reinstall: shared source files serve web/iOS/tvOS. Physical
devices not exercised; existing UI unchanged. This is not an app-wide EPUB scrub.
