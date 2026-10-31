# Current checkpoint: consistent reader badge translucency (31 October)

Approved final direction: all reader badges INCLUDING hamburger use one moderately
translucent frosted surface, not the initially requested very-clear material.
Baseline dedb180 / v232. Change only shared reader-controls.css material tokens
and remove opacity will-change promotion that makes the return/timer wrapper a
backdrop root. Keep geometry, hit targets, animations, audio/state/imports intact.
Apple design skill used: shared monochrome functional glass and legible ink.
Required focused checks: current reader controls + consistency in Chrome/WebKit,
light/sepia/dark, timer/return/transport and mobile/desktop, reduced motion.
Implementation complete; checking candidate. Public and direct LAN .108 reachable;
mDNS/short names not resolving, so use READING_ROOM_PI_HOST=192.168.68.108 with
the existing host-key alias. Added source-owned reader-controls release scope
before starting release: complete fresh build, current controls/consistency
checks, full asset/hash/origin smoke and rollback. No narration synthesis or
collection pagination required for a CSS-only material change. Scope tests pass.
First candidate v233 caught obsolete high-specificity dark close material in
reader-chrome.css. Removed that duplicate, not a new override. No v233 installed;
live remains v232. Corrected candidate being rebuilt through same focused gates.
v234 automated gates passed but visual WebKit review showed text competing with
badge labels when iframe backdrop sampling is unavailable. Rolled back to v232;
firmed the shared neutral backing while retaining translucency. Added conservative
4.5:1 contrast checks across gradient stops/underlying text without relying on blur.
Complete: v235 live on direct LAN and authenticated public HTTPS. Fresh build,
four unit/render/scope/contrast checks, source consolidation, eight candidate
control checks and twelve live themed control checks passed. Actual Library,
Settings, hydration and assets checked in Chrome/WebKit on both origins; all
hash/MIME/recovery gates passed. Phone/desktop screenshots inspected and retained
in Documents/Codex/2026-11-01/reader-badge-material-v235. Native binaries unchanged;
shared iOS reader updates on reopening. Physical iPhone not exercised. Automatic
import helper hashes independently verified unchanged, service healthy9385 books.
Rollback v232 retained; backup release-rollback/20261101-000520-before-v235.
Release receipt ~/.home-books/deployment-history/v235.json copied to Pi Seagate.

# Previous checkpoint: safe automatic import formatting checks (24 October)

Approved: automatically repair high-confidence recognised conversion defects on
new imports, flag uncertain layouts, back up originals and restore on failed
integrity checks. Baseline da7429f / v232. Keep existing catalogue/books untouched
on incremental sync. No UI/native changes; report through existing sync message.
Required: bounded ZIP/XML inspection, strict Word11 signature/thresholds, shared
source repair implementation, unchanged wording/IDs/links/nav/art, atomic source
replacement with original backup/receipt, per-book failures isolated. Tests for
safe/uncertain/invalid inputs, rollback, repeat scan and actual installed helper
integration in isolated data. Verify live no-op sync and service/public status.
Complete: shared source-owned repair, conservative detector, reversible source
replacement and persistent reports installed. Eight new tests plus12 existing
focused tests pass. Staged/installed isolated scanner checks using real Last Don
match the previously browser-tested candidate exactly; clean/existing unchanged,
uncertain fixture flagged, backup verified, repeat no-op. Actual incremental sync
API finishes ready/zero additions; live catalogue/state hashes unchanged,9385 rows.
Pi backup ~/app-restore/scanner-backups/auto-reflow-20261024T090000Z.
No UI/native code/dependency installation. See docs/automatic-import-reflow.md.

# Previous checkpoint: all new Mario Puzo source-layout checks (24 October)

Approved: inspect all new Puzo EPUBs, apply the Dark Arena source repair only
where the same conversion defects exist. Baseline 2df53e1 / live v232.
Do not alter clean EPUBs, original wording, navigation, artwork or app code.
Required: read-only inventory, edition-specific candidates and focused tests,
exact input hashes plus original backups, catalogue modified timestamps,
live font reflow/navigation checks and public byte-hash validation. Preserve
saved reading-state data. No blanket app build/native reinstall required.
Inventory complete: 13 EPUBs. Same Word11 defects in Last Don and the Last Don/
Dark Arena sections of Complete Works. Other ten standalone books have no such
defect. Also corrected namespace-prefixed first CSS rule missed in the initial
Dark Arena stylesheet repair; its existing repaired prose is not processed again.
Candidates built with IDs/hrefs/src/wording checks and byte-identical unaffected
ZIP members. Seven focused tests and 18 candidate font/reflow checks passed:
WebKit all13 plus both collection sections; Chromium changed files/sections.
Installed through guarded installer; original backup on Pi:
~/app-restore/book-repair-backups/puzo-reflow-20261024T080641Z.
Three source EPUBs updated, ten other source hashes unchanged, reading-state
hash unchanged, catalogue remains9385, service healthy. Eight live font checks
passed in WebKit/Chromium, all three authenticated public source hashes match
tested candidates. Screenshots inspected. TV cache identity verified to include
book.modified, updated by installation. No physical device test/native code change.
See docs/puzo-source-reflow.md. Checkpoint complete.
Staged files ~/app-restore/scanner/puzo-reflow-20261024.

# Previous checkpoint: Dark Arena source EPUB reflow (24 October)

Approved: fix individual Dark Arena font/reflow at source, no reader CSS patches.
Baseline 731a525 / live v232. Inspected Word/OCR EPUB SHA256 d62d3a2fd5dfac78ee5e55d6bdc45a3e7de3b1f8a8babf17f755931c7caf1658.
Source has print margins, 6304 empty spacer paragraphs and mid-sentence paragraph
fragments. scripts/repair-dark-arena-epub.py repairs eight prose documents and
their owning stylesheet only; joins 849 clear lowercase continuations. Candidate
SHA256 e3d825de68dfb2a3c6300535a5289475f79b5b0f890ddae3aa3771cc2096ced0.
Three focused tests passed; archive comparison confirms all word/punctuation
characters and IDs retained, navigation/package/artwork byte-identical.
Chromium/WebKit real reader controls: 100% to150% gives 16px to24px, viewport
393px unchanged, no horizontal overflow/transform; wrapped lines increase.
Completed: exact file guard, original/catalog/state backup, atomic replacement,
one modified timestamp update through existing catalogue installer. Backup on Pi:
~/app-restore/book-repair-backups/dark-arena-20261024T074839Z. Reading-state hash
unchanged. Live downloaded EPUB retested in Chromium/WebKit using actual A+
controls, screenshots inspected, no page errors. Authenticated public download
SHA256 matches tested candidate. Service healthy, 9385 catalogue entries retained.
App and native code untouched; iOS shares web reader, TV consumes repaired source.
Physical device not checked; existing precise CFI can shift with repaired DOM.
See docs/dark-arena-source-reflow.md. No new app release/native installation needed.

# Previous checkpoint: embedded import metadata and artwork (23 October)

Approved: fix future new-import metadata/artwork and backfill Puzo imports, not
merge/replace EPUBs. Baseline 88e6df6, app v232 unchanged. Read embedded EPUB
dc:title/dc:creator before filename fallback, normalise conversion prefixes and
reversed/lifespan author names, retain existing entries/corrections. Restore
asynchronous cover hook using current catalogue/map/cache paths. Selected tests:
metadata/invalid EPUB/source hash/idempotent scan tests, existing cover preference
tests, actual scoped Puzo backfill and repeated scan, real search/cover/open
Chrome/WebKit checks. Shared catalogue benefits all formats; no native code or
reader changes. Install helpers with hashes/backups; no app build required.
Completed: helper source ce99790 plus scoped backfill 8e89d8e installed with
hash/syntax validation. Runtime backup ~/app-restore/scanner-backups/embedded-imports-20261023T170207Z.
13 imports repaired, 13 JPEG covers extracted locally (zero network requests).
Collection card's malformed embedded cover replaced only in artwork cache using
existing navy/gold typesetting template; EPUB unchanged, original cover backed up.
Backfill audit ~/app-restore/import-audits/metadata-20261023T170253Z. Reading-state
hash and all 13 original EPUB hashes verified unchanged after repeat scan.
Seven focused metadata/cover tests plus three scanner-path tests passed. Installed
components tested in isolated temp data: new metadata, cover, repeat no-op.
Actual scan no-op confirmed 9385 entries unchanged. Live Chrome/WebKit search
includes all 13 imports, covers load and The Last Don opens without page errors;
saves intercepted. Public authenticated catalogue HTTP200 contains all 13 corrected
entries. Actual screenshot inspected. No app bundle/version or native changes.
See docs/2026-10-23-local-import-metadata-artwork.md for recovery details.

# Previous checkpoint: restored scanner destination repair (23 October)

User's existing New Imports/Mario Puzo EPUB must remain unchanged; user cancelled
the replacement merge. Confirmed scanner and catalogue installer were both pinned
to v229 while app serves v232. Their first scan added 3 rows to the wrong release;
later scans said zero while active catalogue stayed stale. scripts/repair-restored-scanner.py
now resolves the running user service release in both scripts, fail-closed;
3 focused regression tests pass. Applied on Pi with backups under
~/app-restore/scanner-backups/active-release-20261023T164257Z. Actual incremental
scan updated active catalogue 9370 to9373; repeat scan zero, no duplicate imports.
New Puzo ID L6cd27d287bd329720d0a53edd735aeb64e5d52ce downloads byte-identically
to user's original 8216413-byte EPUB. Reader checks passed in Chromium/WebKit:
real catalogue search returns this new ID, file opens, all 12 existing book-level
entries appear, The Godfather landing opens, no page errors. Automated saves
intercepted; originals untouched. Scanner repair source b33cba8, not an app UI
release; no full app rebuild/native reinstall needed.
No app bundles, original EPUBs or saved reading state changed.

# Previous checkpoint: seamless shelves v232

Approved 20 October 2026: deploy the Mac mockup without its separator line.
Baseline b867ffa / live v231; native f23cf95 / build22. Scope: flat shared shelf
surface (white light / black dark), no divider, existing vertical breathing room,
roomier Mac Home cards and reduced sidebar gutter. Phone controls, book artwork,
reader, playback, saved state and dependencies remain unchanged. Native TV shelf
gradient/divider assessed and removed for parity, build23. Selected coverage:
Chrome/WebKit shelf geometry/menus at phone/tablet/Mac sizes and both themes,
live origins; native build and focused remote library test. Canonical release
script retains mandatory full gates; do not skip them. Rollback v231/build22.
Completed: v232 live on LAN and public HTTPS, full canonical candidate/post-install
gates passed and provenance recorded on Mac/Pi. Additional live Chrome/WebKit
surface/menu/Library/Settings checks passed at phone/Mac sizes in both themes;
screenshots inspected. Both TVs independently confirmed build23, Living Room
launch passed; Bedroom asleep, foreground launch unverified. Three focused TV
remote tests passed. Prior v231/signed build22 retained. No native iOS reinstall
needed; shared web UI updated. See docs/seamless-shelves-v232.md and native
tvos/RELEASE-1.1-build23.md for details.

# Previous checkpoint: design refinements v231

Completed and deployed 20 October 2026. See docs/design-refinements-v231.md
for scope, dependency/override review, tested candidate provenance, authorized
installer-only resume and validation. Web/iOS shared UI v231 is live on LAN and
public HTTPS. Both Apple TVs have 1.1 build22 installed; Living Room launch passed,
Bedroom awake-device launch remains unverified. Physical TV remote/audio not
tested. Prior web v230 and signed TV build21 retained for rollback.

# Previous checkpoint: transparent title/bookmark mark

Baseline: exact v229 source commit804613f, recovered editable clone on Mac.
User requested the iOS open-book icon without its green background in title and
bookmark, matching Home TV. Preserve aspect ratio and all unrelated UI/features.

Implemented: background-extracted transparent PNG master (built-in image edit,
not a redraw request), deterministic proportional title/favicon asset builder,
HomeBooksMark contains the image in existing40x40 layout, versioned favicon URL.
Installable iOS and existing192/512/Apple-touch icons unchanged. Updated focused
asset/title tests, added recovered-layout complete-candidate installer with backup
and hash verification/rollback. Candidate version230.

Completed: clean build/typecheck; focused transparent asset and proportional
title/layout tests passed. Candidate installed as complete v230 release from
fd090c2 with34verified file hashes and rollback directory on Pi. Actual LAN
Chrome/WebKit light/dark Library/Settings and title tests passed; screenshots
visually inspected. Public SVG MIME and exact contents passed; public Chrome
and WebKit light/dark route, hydration, Library and Settings checks passed.
Native installable artwork unchanged; shared web/iOS title
receives this release. Native TV title/bookmark surface was not changed by this
web-specific request; no TV rebuild or installation claimed.

Canonical editable clone: /Users/anuj-mac/Developer/home-books-web. Preserved
source archive: ~/app-restore/home-books-source-fd090c2.tar.gz on Pi.
Image edit prompt: remove only green backdrop/shadow from iOS book, preserve
silhouette/proportions; built-in image tool. Cutout source kept in assets/branding.
