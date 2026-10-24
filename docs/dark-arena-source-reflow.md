# Dark Arena source repair — 24 October 2026

The later all-Puzo check corrected the remaining first stylesheet rule; see
`puzo-source-reflow.md` for that follow-up and the current candidate manifest.

Scope: individual The Dark Arena by Mario Puzo, not Complete Works. User asked
for a source correction rather than reader patches. Web release remains v232.

The Word11/OCR EPUB encoded print-line fragments as paragraphs with many empty
nonbreaking-space paragraphs, varying right margins and nested font ratios.
Magnifying that layout made it look like page zoom rather than reflowing prose.
The reader's font control itself was not using a zoom transform.

## Reproduction and correction

`scripts/repair-dark-arena-epub.py INPUT.epub NEW.epub` refuses input overwrites and
unrecognised editions. It removes converter spacer paragraphs, joins only clear
mid-sentence lowercase continuations, retains link IDs/emphasis and repairs the
existing owning Word CSS rules. No appended override, runtime hook or app change.
849 joins, 6304 spacer paragraphs removed, eight prose documents repaired.

Original SHA256:
`d62d3a2fd5dfac78ee5e55d6bdc45a3e7de3b1f8a8babf17f755931c7caf1658`

Installed SHA256:
`e3d825de68dfb2a3c6300535a5289475f79b5b0f890ddae3aa3771cc2096ced0`

`scripts/install-dark-arena-repair.py` guards the exact original and candidate
hashes, backs up the EPUB/catalogue/reading state, atomically replaces only this
file, and updates its modified timestamp through the existing catalogue installer.
Any installer failure restores the original EPUB/catalogue and restarts service.

Pi backup:
`/home/anujjha1989/app-restore/book-repair-backups/dark-arena-20261024T074839Z`

Original path:
`/mnt/seagate/ReadingRoom/library/Books/Archive/New Imports/The Dark Arena{Puzo, Mario}(2004, Ballantine){4436609} libgen.li.epub`

## Focused validation

- Three durable tests: `python3 tests/dark-arena-repair.test.py`.
- ZIP member ordering identical. Only eight prose files and stylesheet changed.
  All prose non-whitespace characters/punctuation and IDs preserved; cover,
  package, navigation and remaining members byte-identical.
- Actual reader A+ controls in Chromium and WebKit: 100%→150% produces
  16px→24px text. Viewport stays 393px with no horizontal overflow or body
  transform/zoom; wrapped lines increase. Live LAN book used after installation.
  Test catalogue fixture isolates selection; state saves intercepted throughout.
- Public authenticated book download matches installed SHA256.
- Catalogue still 9385 entries; service healthy; saved reading-state hash unchanged.
- Screenshot of reported paragraph inspected after size change.

iOS shares the web EPUB reader; tvOS reads the same repaired source. Updated
catalogue modified timestamp invalidates the native source cache. No native code
changed or reinstallation needed. Physical iPhone/TV not tested. Reopen the book
to discard an already-open old document. Existing exact CFI/page numbers may move
because the EPUB paragraph structure has been repaired; stored progress was not
rewritten. This is an edition-specific source repair, not a new automatic import
heuristic for unrelated books.
