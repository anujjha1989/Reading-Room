# Reader badge material

Final user direction: every reader badge, including the hamburger, should share
moderate translucency that keeps labels readable. No very-clear glass, no layout
or behaviour changes. Apple-design skill informed functional-layer glass, shared
monochrome ink, contrast and preservation of motion/hit areas.

The shared owner is app/reader-controls.css. Refined its existing material token
instead of adding overrides or per-button surfaces. Removed opacity will-change
promotion from the common chrome animation rule: on the return/timer wrapper it
creates a backdrop root, preventing child blur from sampling the page. Transform
promotion, actual opacity/transform transitions, hit areas and all actions remain.
Title, close, page, hamburger, transport, return and timer use identical surface,
ink, rim, shadow and blur. Light/sepia get a slightly firmer white frost; dark
gets a restrained neutral translucent gradient. Existing 26px blur retained.
Removed the obsolete dark close-button material from reader-chrome.css: it had
higher specificity than the shared owner and caused the first focused check to
fail. The failed v233 candidate was not installed; live remained v232.

Focused release path --focus=reader-controls builds a fresh complete candidate,
runs rendered/hydration and deployment-scope checks, then existing reader control
and consistency checks in Chromium/WebKit. Coverage includes all themes, phone
and desktop, timer/return, fade/press and navigation/volume controls. The existing
consistency test is extended, not duplicated; it can test actual release origins
with intercepted fixture books/audio/state and an authenticated public session.
Full asset/hash checks, LAN/public rendered smoke and automatic rollback remain.
No audio synthesis, unrelated collection pagination or blanket app suite.

Shared web reader covers browser and iOS WKWebView; no native code changed.
Native tvOS uses its own remote toolbar, not these floating badge components.
v234 passed automated checks but was rolled back after visual WebKit review:
where backdrop blur cannot sample iframe text, the light backing let content
compete with labels. The final regular-glass backing retains 18–24% transparency
and adds a conservative 4.5:1 label-contrast test over bright/dark underlying text,
independent of blur support. Shared tint/ink/geometry/motion remain unchanged.
Final result: v235 deployed and verified on LAN and authenticated public HTTPS.
Four unit/render/scope/contrast checks, source consolidation, eight candidate
reader checks and twelve live checks passed. Library/Settings/hydration/asset
smokes passed on both origins in Chrome/WebKit. All gradient stops retain
translucency and conservative label contrast without blur. Screenshots inspected
and retained at Documents/Codex/2026-11-01/reader-badge-material-v235.

Source commit78008ea; receipt ~/.home-books/deployment-history/v235.json, also on
Pi /mnt/seagate/ReadingRoom/deployment-history/v235.json. Previous v232 retained;
rollback backup ~/app-restore/release-rollback/20261101-000520-before-v235.
Automatic import helper hashes remain unchanged; service retains9385 books and
four reading-state entries. Tests intercept progress writes. No physical iPhone
check/native reinstall; the iOS book reader shares the deployed web source.

v236 (user request, 1 November: "a little transparent like liquid glass", from a
mockup): lowered each gradient stop to the least opacity that still passes the
conservative no-blur 4.5:1 label test (tests/reader-material.test.mjs). Light/
sepia stops .55–.58 (was .76–.82); dark uses darker tints at .66–.70 (was .78–.82)
and a slightly brighter rim (.24). Blur, ink, geometry and motion unchanged.
