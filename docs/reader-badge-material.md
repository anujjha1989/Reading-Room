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
Final deployment/visual result to be recorded after verification.
