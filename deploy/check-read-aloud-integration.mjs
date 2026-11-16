import { readFileSync } from "node:fs";

const engine = readFileSync("app/readAloudEngine.ts", "utf8");
const controller = readFileSync("app/readAloudController.ts", "utf8");
const hook = readFileSync("app/useReadAloud.ts", "utf8");
const reader = readFileSync("app/BookReader.tsx", "utf8");
const transport = readFileSync("app/ReadAloudTransport.tsx", "utf8");
const ttsServer = readFileSync("server/rr-tts.mjs", "utf8");
const template = readFileSync("dist/index.html", "utf8");
const synthesisQueue = readFileSync("server/synthesis-queue.mjs", "utf8");
const deploy = readFileSync("deploy/deploy.sh", "utf8");

let failures = 0;
const check = (condition, label) => {
  console.log(`${condition ? "ok  " : "FAIL"}  ${label}`);
  if (!condition) failures += 1;
};

check(/import "\.\/readAloudEngine"/.test(reader), "narration engine is bundled by BookReader");
check(!/read-aloud-v|read-aloud\.js/.test(template + deploy), "no separately deployed narration script remains");
check(/registerReadAloudEngine/.test(engine + controller) && /useSyncExternalStore/.test(hook),
  "React and the engine share a typed store");
check(!/window\.rr/.test(engine + controller + hook), "no narration browser-global API remains");
check(/0\.88/.test(engine) && !/\* 0\.5\b/.test(engine), "automatic following uses the lower viewport band");
check(/PAGE_TURN_SETTLE\s*=\s*5\d\d/.test(engine) && /await sleep\(PAGE_TURN_SETTLE\)/.test(engine),
  "paginated turns settle before another turn");
check(/rr-reading-mode-change/.test(engine) && /rr-reading-mode-change/.test(reader)
  && /anchorText/.test(engine) && /restoreAfterModeChange/.test(engine),
  "active narration is restored across mode changes");
check(/rr-reading-highlight-overlay/.test(engine) && /lines\.forEach/.test(engine)
  && !/CSS\.highlights/.test(engine), "highlight rectangles are merged per visual line");
check(/function highlight\(doc: NarrationDocument, range: Range\)\s*{[\s\S]{0,500}?clearHighlights\(\);/.test(engine)
  && /querySelectorAll\("\.rr-reading-highlight-overlay"\)/.test(engine)
  && !/function highlight\([^)]*\)\s*{\s*clearHighlights\(doc\)/.test(engine),
  "each sentence replaces every previous narration highlight");
check(/STALL_TIMEOUT/.test(engine) && /armStallWatchdog/.test(engine) && /stallRetries <= 2/.test(engine),
  "stalled clips have bounded automatic recovery");
check(/STARTUP_CHARS\s*=\s*80/.test(engine)
  && /function prepareStartupClip\(doc: NarrationDocument, index: number\)/.test(engine)
  && /startupSplitOffset\(item\.text, STARTUP_CHARS\)/.test(engine)
  && /prepareStartupClip\(state\.doc, cursor\)/.test(engine)
  && /prepareStartupClip\(state\.doc, at\)/.test(engine),
  "new reading positions split the first clip only at a natural boundary");
check(/if \(!ok\) \{[\s\S]{0,400}?void step\(mine\)/.test(engine),
  "chapter document swaps resume the narration pump");
check(/LOAD_TIMEOUT\s*=\s*25000/.test(engine)
  && /armStallWatchdog\(text, mine, LOAD_TIMEOUT\)/.test(engine),
  "uncached audio gets a synthesis window before stall recovery");
check(/queueFor\(voice\)\.acquire\(key/.test(ttsServer)
  && /kokoroSynthesis : \/-high\$\/\.test\(voice\) \? slowSynthesis : synthesis/.test(ttsServer)
  && /jobs\.get\(key\)/.test(synthesisQueue)
  && /await lease.promise/.test(ttsServer),
  "playback joins an in-progress prefetch instead of synthesising the clip twice");
check(/createKokoroPool\(\{ size: 1 \}\)/.test(ttsServer)
  && /kokoroSynthesis = createSynthesisQueue\(\{ concurrency: 1/.test(ttsServer),
  "Kokoro keeps one model and one CPU-bounded synthesis lane");
check(/function warmAhead\(start: number, count: number\)/.test(engine)
  && /warmAhead\(cursor \+ 1, 6\)/.test(engine)
  && /warmAhead\(at \+ 1, 6\)/.test(engine)
  && /lane\(start\)/.test(engine) && /lane\(start \+ 1\)/.test(engine)
  && /lane\(index \+ 2\)/.test(engine),
  "six-clip warm-ahead uses two ordered Piper lanes instead of a request burst");
check(/playbackState\s*=\s*["']paused["']/.test(engine)
  && /setActionHandler\(["']play["']/.test(engine), "iOS media resume retains an actionable paused session");
check(/!held\.ended && !held\.error/.test(engine)
  && /armStallWatchdog\(stallText, epoch, held\.readyState < 2 \? LOAD_TIMEOUT : STALL_TIMEOUT\)/.test(engine),
  "resume never replays a finished clip and always arms stall recovery");
check(/if \(retry\) replaceAudioElement\(\);/.test(engine) && /function replaceAudioElement\(\)/.test(engine),
  "Play after a recovery pause swaps in a fresh, gesture-authorised audio element");
check(/rr-read-transport/.test(transport) && /ReadAloudTransport/.test(reader),
  "floating transport is React-owned");

console.log(`\n${failures ? `${failures} FAILED` : "read-aloud integration checks passed"}`);
process.exit(failures ? 1 : 0);
