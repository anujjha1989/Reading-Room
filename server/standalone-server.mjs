// The Reading Room — local library server.
// Serves the catalogue UI and local book files, syncs
// reading state across devices, and enriches covers from Open Library.
// Dependency-free: only Node built-ins.

import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createReadStream, readFileSync } from "node:fs";
import { access, readFile, stat, mkdir, writeFile, rename, readdir, unlink } from "node:fs/promises";
import { basename, extname, join, normalize, resolve, dirname } from "node:path";
import { homedir, networkInterfaces } from "node:os";
import { gzipSync } from "node:zlib";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { settingsRoute } from "./rr-settings.mjs";
import { ttsRoute } from "./rr-tts.mjs";
import { mutationProblem, cleanReadingState } from "./request-guard.mjs";

const APP_VERSION = "1.1";
const startedAt = Date.now();
let shuttingDown = false;

// READING_ROOM_HOST is preferred on Linux. HOSTNAME remains as a legacy
// fallback for compatibility with the original macOS launcher.
const host = process.env.READING_ROOM_HOST || process.env.HOSTNAME || "0.0.0.0";
const port = Number(process.env.PORT || 4311);
const httpsPort = Number(process.env.READING_ROOM_HTTPS_PORT || port + 1);
const certPath = process.env.READING_ROOM_CERT || "";
const keyPath = process.env.READING_ROOM_KEY || "";
const siteRoot = resolve(process.env.READING_ROOM_SITE || join(process.cwd(), "site"));
const driveIdPattern = /^[A-Za-z0-9_-]{10,100}$/;

const dataDir = resolve(
  process.env.READING_ROOM_DATA ||
    join(homedir(), "Library", "Application Support", "The Reading Room")
);
const statePath = process.env.READING_ROOM_STATE || join(dataDir, "library-state.json");
const backupDir = join(dataDir, "state-backups");
const coverCachePath = join(dataDir, "cover-cache.json");
const downloadedCoverDir = join(dataDir, "downloaded-covers");
const downloadedCovers = new Map();
const coverDownloads = new Set();
const coverChoices = new Map();
const titleFixPath = join(dataDir, "title-fixes.json");
const authorFixPath = join(dataDir, "author-fixes.json");
// Books whose Drive file is gone. catalog.json is rebuilt from static snapshots
// that never contacted Drive, so a deleted file reappears on every rescan -
// hiding it has to be recorded outside the catalogue, like the title fixes.
const hiddenIdsPath = join(dataDir, "hidden-ids.json");
const catalogPath = join(siteRoot, "catalog.json");

const MAX_STATE_BODY = 256 * 1024;
const BACKUP_MIN_INTERVAL = 60 * 60 * 1000;   // at most one state backup per hour
const BACKUP_KEEP = 10;
const STATIC_CACHE_MAX_BYTES = 6 * 1024 * 1024;   // per file kept in memory
const NEGATIVE_COVER_TTL = 45 * 24 * 60 * 60 * 1000;   // retry "no cover" after ~6 weeks

// Cover warmer: a global rate limit rather than a per-request sleep, so a large
// catalogue finishes in a reasonable time while staying polite to Open Library.
const WARMER_CONCURRENCY = Math.max(1, Number(process.env.READING_ROOM_WARM_CONCURRENCY || 4));
const WARMER_PER_SECOND = Math.max(0.2, Number(process.env.READING_ROOM_WARM_RATE || 3));

// ---------------------------------------------------------------------------
// QR encoder (byte mode, ECC level M, versions 1-10). Used by /connect so a
// phone can join the library without anyone typing an IP address.
// ---------------------------------------------------------------------------
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
}
const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= gfMul(poly[j], 1);
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const result = new Array(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ result[0];
    result.shift();
    result.push(0);
    for (let i = 0; i < ecCount; i += 1) result[i] ^= gfMul(gen[i + 1], factor);
  }
  return result;
}

const QR_VERSIONS = {
  1:  { ec: 10, groups: [[1, 16]] },
  2:  { ec: 16, groups: [[1, 28]] },
  3:  { ec: 26, groups: [[1, 44]] },
  4:  { ec: 18, groups: [[2, 32]] },
  5:  { ec: 24, groups: [[2, 43]] },
  6:  { ec: 16, groups: [[4, 27]] },
  7:  { ec: 18, groups: [[4, 31]] },
  8:  { ec: 22, groups: [[2, 38], [2, 39]] },
  9:  { ec: 22, groups: [[3, 36], [2, 37]] },
  10: { ec: 26, groups: [[4, 43], [1, 44]] },
};
const QR_ALIGNMENT = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};
const QR_MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

const qrCapacity = (version) =>
  QR_VERSIONS[version].groups.reduce((sum, [count, size]) => sum + count * size, 0);

function bchFormat(value) {
  let d = value << 10;
  for (let i = 4; i >= 0; i -= 1) if (d & (1 << (i + 10))) d ^= 0x537 << i;
  return ((value << 10) | d) ^ 0x5412;
}

function bchVersion(version) {
  let d = version << 12;
  for (let i = 5; i >= 0; i -= 1) if (d & (1 << (i + 12))) d ^= 0x1f25 << i;
  return (version << 12) | d;
}

function qrCodewords(bytes, version) {
  const capacity = qrCapacity(version);
  const bits = [];
  const put = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4);                                   // byte mode
  put(bytes.length, version < 10 ? 8 : 16);         // character count
  for (const byte of bytes) put(byte, 8);
  const totalBits = capacity * 8;
  put(0, Math.min(4, totalBits - bits.length));     // terminator
  while (bits.length % 8) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  const PAD = [0xec, 0x11];
  for (let i = 0; data.length < capacity; i += 1) data.push(PAD[i % 2]);

  const { ec: ecCount, groups } = QR_VERSIONS[version];
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i += 1) {
      const block = data.slice(offset, offset + size);
      offset += size;
      dataBlocks.push(block);
      ecBlocks.push(rsEncode(block, ecCount));
    }
  }
  const out = [];
  const longest = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < longest; i += 1) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i]);
  }
  for (let i = 0; i < ecCount; i += 1) for (const block of ecBlocks) out.push(block[i]);
  return out;
}

function qrTemplate(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(null));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));
  const put = (row, col, value) => {
    if (row < 0 || col < 0 || row >= size || col >= size) return;
    modules[row][col] = value;
    reserved[row][col] = true;
  };
  for (const [baseRow, baseCol] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        put(baseRow + r, baseCol + c, inside && (r === 0 || r === 6 || c === 0 || c === 6 ||
          (r >= 2 && r <= 4 && c >= 2 && c <= 4)));
      }
    }
  }
  for (let i = 8; i < size - 8; i += 1) {
    put(6, i, i % 2 === 0);
    put(i, 6, i % 2 === 0);
  }
  const centers = QR_ALIGNMENT[version];
  for (const row of centers) {
    for (const col of centers) {
      if ((row <= 8 && col <= 8) || (row <= 8 && col >= size - 9) ||
          (row >= size - 9 && col <= 8)) continue;
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          put(row + r, col + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
        }
      }
    }
  }
  put(size - 8, 8, true);
  for (let i = 0; i < 9; i += 1) {
    if (modules[8][i] === null) put(8, i, false);
    if (modules[i][8] === null) put(i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    if (modules[8][size - 1 - i] === null) put(8, size - 1 - i, false);
    if (modules[size - 1 - i][8] === null) put(size - 1 - i, 8, false);
  }
  if (version >= 7) {
    for (let i = 0; i < 6; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        if (modules[size - 11 + j][i] === null) put(size - 11 + j, i, false);
        if (modules[i][size - 11 + j] === null) put(i, size - 11 + j, false);
      }
    }
  }
  return { modules, reserved, size };
}

function qrPenalty(grid, size) {
  let score = 0;
  for (let i = 0; i < size; i += 1) {
    for (const byRow of [true, false]) {
      let run = 1;
      for (let j = 1; j < size; j += 1) {
        const prev = byRow ? grid[i][j - 1] : grid[j - 1][i];
        const cur = byRow ? grid[i][j] : grid[j][i];
        if (cur === prev) run += 1;
        else { if (run >= 5) score += run - 2; run = 1; }
      }
      if (run >= 5) score += run - 2;
    }
  }
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }
  const A = [true, false, true, true, true, false, true, false, false, false, false];
  const B = [false, false, false, false, true, false, true, true, true, false, true];
  const hits = (get, start) => {
    let a = true;
    let b = true;
    for (let k = 0; k < 11; k += 1) {
      const v = get(start + k);
      if (v !== A[k]) a = false;
      if (v !== B[k]) b = false;
    }
    return (a ? 1 : 0) + (b ? 1 : 0);
  };
  for (let i = 0; i < size; i += 1) {
    for (let j = 0; j <= size - 11; j += 1) {
      score += 40 * hits((k) => grid[i][k], j);
      score += 40 * hits((k) => grid[k][i], j);
    }
  }
  let dark = 0;
  for (let r = 0; r < size; r += 1) for (let c = 0; c < size; c += 1) if (grid[r][c]) dark += 1;
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

function qrMatrix(text) {
  const bytes = [...Buffer.from(text, "utf8")];
  let version = 0;
  for (let v = 1; v <= 10; v += 1) {
    if (bytes.length * 8 + 4 + (v < 10 ? 8 : 16) <= qrCapacity(v) * 8) { version = v; break; }
  }
  if (!version) throw new Error("Text too long for QR");
  const codewords = qrCodewords(bytes, version);
  const { modules, reserved, size } = qrTemplate(version);

  let bitIndex = 0;
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (const col of [right, right - 1]) {
        if (reserved[row][col]) continue;
        const byte = codewords[bitIndex >> 3];
        modules[row][col] = byte !== undefined && ((byte >>> (7 - (bitIndex & 7))) & 1) === 1;
        bitIndex += 1;
      }
    }
    upward = !upward;
  }

  let best = null;
  for (let mask = 0; mask < 8; mask += 1) {
    const grid = modules.map((row, r) =>
      row.map((v, c) => (reserved[r][c] ? v : v !== QR_MASKS[mask](r, c))));
    const fbits = bchFormat((0b00 << 3) | mask);      // 0b00 = ECC level M
    const at = (i) => ((fbits >>> (14 - i)) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) grid[8][i] = at(i);
    grid[8][7] = at(6);
    grid[8][8] = at(7);
    grid[7][8] = at(8);
    for (let i = 9; i <= 14; i += 1) grid[14 - i][8] = at(i);
    for (let i = 0; i <= 6; i += 1) grid[size - 1 - i][8] = at(i);
    for (let i = 7; i <= 14; i += 1) grid[8][size - 15 + i] = at(i);
    grid[size - 8][8] = true;
    if (version >= 7) {
      const vbits = bchVersion(version);
      for (let i = 0; i < 18; i += 1) {
        const bit = ((vbits >>> i) & 1) === 1;
        grid[Math.floor(i / 3)][size - 11 + (i % 3)] = bit;
        grid[size - 11 + (i % 3)][Math.floor(i / 3)] = bit;
      }
    }
    const score = qrPenalty(grid, size);
    if (!best || score < best.score) best = { score, grid };
  }
  return best.grid;
}

function qrSvg(text, { size = 260, quiet = 3, dark = "#26332f", light = "#fffdf7" } = {}) {
  const grid = qrMatrix(text);
  const span = grid.length + quiet * 2;
  let path = "";
  for (let r = 0; r < grid.length; r += 1) {
    for (let c = 0; c < grid.length; c += 1) {
      if (grid[r][c]) path += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" ` +
    `viewBox="0 0 ${span} ${span}" shape-rendering="crispEdges" role="img" aria-label="QR code">` +
    `<rect width="${span}" height="${span}" rx="1" fill="${light}"/>` +
    `<path d="${path}" fill="${dark}"/></svg>`;
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------
function normalized(value) {
  return (value || "").normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  response.end(body);
}

const acceptsGzip = (request) => /\bgzip\b/.test(request.headers["accept-encoding"] || "");
const escapeHtml = (s) => String(s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// A title that ends mid-word or on a dangling stop-word / open paren.
function isTruncated(title) {
  if (!title) return false;
  if (/[A-Za-z]_$/.test(title)) return true;
  if (title.endsWith("(") || /\(v[\d.]*$/.test(title)) return true;
  if (/[a-z]\s+(of|on|to|and|the|a|an|my|from|in|for|as|at|is)$/.test(title)) return true;
  if (/\b\d+\s+of$/.test(title)) return true;
  return false;
}

function lanAddress() {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      if (/^169\.254\./.test(entry.address)) continue;
      return entry.address;
    }
  }
  return "";
}

// ---------------------------------------------------------------------------
// Reading state (cross-device sync) + rotating backups
// ---------------------------------------------------------------------------
const libraryState = new Map();
let writeChain = Promise.resolve();
let lastBackupAt = 0;

async function loadLibraryState() {
  try {
    const parsed = JSON.parse(await readFile(statePath, "utf8"));
    const states = Array.isArray(parsed) ? parsed : parsed?.states || [];
    for (const s of states) if (s && typeof s.bookId === "string") libraryState.set(s.bookId, s);
    console.log(`Loaded ${libraryState.size} reading states from ${statePath}`);
  } catch (error) {
    if (error?.code !== "ENOENT") console.error("Could not read reading state:", error.message);
  }
}

async function rotateBackup(snapshot) {
  const now = Date.now();
  if (now - lastBackupAt < BACKUP_MIN_INTERVAL) return;
  lastBackupAt = now;
  try {
    await mkdir(backupDir, { recursive: true });
    const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
    await writeFile(join(backupDir, `library-state.${stamp}.json`), snapshot);
    const files = (await readdir(backupDir)).filter((f) => f.startsWith("library-state.")).sort();
    for (const stale of files.slice(0, Math.max(0, files.length - BACKUP_KEEP))) {
      await unlink(join(backupDir, stale)).catch(() => {});
    }
  } catch (error) {
    console.error("Could not write state backup:", error.message);
  }
}

function persistLibraryState() {
  const snapshot = JSON.stringify({ states: [...libraryState.values()] });
  writeChain = writeChain
    .then(async () => {
      await mkdir(dirname(statePath), { recursive: true });
      const tmp = join(dirname(statePath), `.library-state.${process.pid}.tmp`);
      await writeFile(tmp, snapshot);
      await rename(tmp, statePath);
      await rotateBackup(snapshot);
    })
    .catch((error) => console.error("Could not save reading state:", error.message));
  return writeChain;
}

function readRequestBody(request, limit) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error("Payload too large")); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

async function handleLibraryState(request, response) {
  if (request.method === "GET") {
    sendJson(response, 200, { states: [...libraryState.values()], storage: "server" });
    return;
  }
  if (request.method === "POST") {
    let incoming;
    try { incoming = JSON.parse(await readRequestBody(request, MAX_STATE_BODY) || "{}"); }
    catch { sendJson(response, 400, { saved: false, error: "Invalid JSON" }); return; }
    const items = Array.isArray(incoming) ? incoming : [incoming];
    let changed = false;
    for (const raw of items.slice(0, 500)) {
      const item = cleanReadingState(raw);
      if (!item) continue;
      const previous = libraryState.get(item.bookId);
      const incomingAt = Number(item.updatedAt) || 0;
      const previousAt = Number(previous?.updatedAt) || 0;
      if (previous && incomingAt !== 0 && previousAt > incomingAt) continue;
      libraryState.set(item.bookId, { ...previous, ...item });
      changed = true;
    }
    if (changed) await persistLibraryState();
    sendJson(response, 200, { saved: changed, storage: "server" });
    return;
  }
  sendJson(response, 405, { saved: false, error: "Method not allowed" });
}

// ---------------------------------------------------------------------------
// Catalog (with title-fix overrides applied) + cover cache
// ---------------------------------------------------------------------------
let catalog = [];
let titleFixes = {};                 // bookId -> corrected title
let authorFixes = {};                // bookId -> corrected author
let hiddenIds = {};                  // bookId -> { at, reason }
const coverCache = new Map();        // normkey -> { coverId } | { none: true, at }
let catalogGzip = null;
let catalogBuffer = null;
let catalogEtag = "";
let coverCacheDirty = false;
let appCssHref = "";                 // hashed stylesheet from the built site
const warmerProgress = { total: 0, done: 0, running: false, fixes: 0 };

async function loadCatalogAndCaches() {
  try { catalog = JSON.parse(await readFile(catalogPath, "utf8")); }
  catch (error) { console.error("Could not read catalog:", error.message); catalog = []; }
  try { titleFixes = JSON.parse(await readFile(titleFixPath, "utf8")); } catch { titleFixes = {}; }
  try { authorFixes = JSON.parse(await readFile(authorFixPath, "utf8")); } catch { authorFixes = {}; }
  try { hiddenIds = JSON.parse(await readFile(hiddenIdsPath, "utf8")); } catch { hiddenIds = {}; }
  try {
    const raw = JSON.parse(await readFile(coverCachePath, "utf8"));
    for (const [k, v] of Object.entries(raw)) coverCache.set(k, v);
    console.log(`Loaded ${coverCache.size} cached covers`);
  } catch { /* first run */ }
  try {
    const html = await readFile(join(siteRoot, "index.html"), "utf8");
    appCssHref = (html.match(/href="(\/assets\/index-[^"]+\.css)"/) || [])[1] || "";
  } catch { /* stats page falls back to its own styles */ }
  rebuildCatalog();
}

// <catalog-tidy>
// Presentation-time clean-up of the catalogue. The scan output is left alone
// (and stays the source of truth); everything below is derived on load so a
// rescan can never bring the problems back.
//  1. Obvious metadata slips are repaired: author and title swapped by an
//     "Author - Title" file name, an author field holding "Title (Author)",
//     and an author hidden at the end of the title ("... by Name").
//  2. Graphic Novel is only for real comics: comic archive formats, the known
//     comic series folders, and a few comics saved as ebooks. Text books that
//     merely sit inside a "Graphic Novels" folder are filed by their other
//     folders instead, and lose the Graphic Novels collection tag.
//  3. The same work saved more than once (EPUB + MOBI, or several collection
//     folders) is shown once. The kept copy inherits every collection of the
//     copies it replaces, so Booker Prize, Pulitzer etc. stay complete.
function tidyCatalog(rows) {
  const rank = { EPUB: 0, AZW3: 1, AZW: 1, MOBI: 2, PDF: 3, DOCX: 4, DOC: 4, RTF: 5, TXT: 6, CBZ: 7, CBR: 8 };
  const norm = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const comicSeriesPath = /\b(?:sin city|calvin and hobbes|persepolis|bheriya)\b/;
  const comicTitle = /^(?:habibi|blankets|watchmen full 1 to 12|fun home\b|stephen king s the dark tower beginnings\b|paul auster city of glass graphic novel\b)/;
  const isComic = (b) => {
    const format = String(b.format || "").toUpperCase();
    if (format === "CBR" || format === "CBZ") return true;
    if (!["PDF", "EPUB", "MOBI", "AZW3", "AZW"].includes(format)) return false;
    return comicSeriesPath.test(norm(`${b.path} ${(b.collections || []).join(" ")}`)) || comicTitle.test(norm(b.title));
  };
  const textCategory = (b) => {
    const place = norm(`${(b.path || "").replace(/graphic novels?|comics?/gi, " ")} ${(b.collections || []).filter((c) => !/^graphic novels?(?: collections)?$/i.test(c)).join(" ")}`);
    if (/\bscripts?\b/.test(place)) return "Script";
    if (/non fiction|biograph|autobiograph|history|true crime|technical|travel|science collection|self improvement/.test(place)) return "Non-Fiction";
    if (/poetry|poems?/.test(place)) return "Poetry";
    if (/fiction|novels?|short stories|fantasy|classics|top 100|top books|ludlum|xanth|shannara/.test(place)) return "Fiction";
    return "General";
  };

  // --- 1. metadata slips -------------------------------------------------
  const folderSize = new Map();
  const lastFolder = (b) => norm(String(b.path || "").split(" / ").pop());
  for (const b of rows) folderSize.set(lastFolder(b), (folderSize.get(lastFolder(b)) || 0) + 1);
  const notAPerson = /collection|prize|books?|list|classics|stories|novels?|series|works|script|archive|imports|inbox|fiction|history|science|comics?|library|edition|reading|best|top|awards?|biograph|memoir/i;
  const personLike = (t) => /^[A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){1,3}$/.test(String(t).trim()) && !notAPerson.test(t);
  const stats = { demoted: 0, promoted: 0, merged: 0, swapped: 0, authorsFromTitle: 0 };
  const repaired = rows.map((b) => {
    let { title, author } = b;
    let touched = false;
    if (author && personLike(title) && lastFolder(b) === norm(title) && (folderSize.get(norm(title)) || 0) >= 4 && norm(author) !== norm(title)) {
      [title, author] = [author, title]; touched = true; stats.swapped++;
    }
    const paren = /^(.+?)\s*\(([^()]+)\)\s*$/.exec(author || "");
    if (paren && personLike(paren[2].replace(/\s*&\s*/g, " ")) ) {
      const generic = /^(?:unknown|episode\s+\w+|droids?)$/i.test(title);
      if (generic || norm(title) === norm(paren[1])) { title = generic && /^episode/i.test(title) ? `${title}: ${paren[1]}` : paren[1]; }
      author = paren[2].trim(); touched = true; stats.authorsFromTitle++;
    }
    if (!author) {
      const by = /^(.{3,}?)\s+by\s+((?:[A-Z][A-Za-z.'-]*\.?\s*){1,4})$/.exec(title || "");
      if (by && personLike(by[2].trim()) && !/\bscript\b/i.test(by[1] + title)) { title = by[1].trim(); author = by[2].trim(); touched = true; stats.authorsFromTitle++; }
    }
    return touched ? { ...b, title, author, incomplete: !author } : b;
  });
  // Grouping ignores spacing, so "TheScarletLetter.pdf" matches "The Scarlet
  // Letter" and "Ghost Writer" matches "Ghostwriter".
  const compact = (v) => norm(v).replace(/ /g, "");
  const keyOf = (b) => {
    if (/^(?:CBR|CBZ)$/i.test(b.format)) return b.workKey;
    return b.author ? `${compact(b.title)}|${compact(b.author)}` : "";
  };
  const workKeyOf = (b) => `${norm(b.title)}|${norm(b.author)}`;

  // --- 2. categories -----------------------------------------------------
  const fixed = repaired.map((b) => {
    // Actual screenplays belong in Scripts even when imported under Books.
    // Do not confuse screenwriting instruction with the screenplay itself.
    const title = String(b.title || "");
    const instruction = /^(?:screenplay$|four screenplays\b|the art of plotting\b|good scripts,? bad scripts\b)|\b(?:foundations of screenwriting|learning the craft|guide to screenwriting|studies in the american screenplay)\b/i.test(title);
    const screenplay = !instruction && /\b(?:screenplay|shooting script|first draft script)\b|\bscript(?: book)?\s*\d*$/i.test(title);
    if (screenplay || /^(?:FDX)$/i.test(b.format)) return { ...b, category: "Script" };
    const comic = isComic(b);
    if (comic && b.category !== "Graphic Novel") { stats.promoted++; return { ...b, category: "Graphic Novel" }; }
    if (!comic && b.category === "Graphic Novel") {
      stats.demoted++;
      return { ...b, category: textCategory(b), collections: (b.collections || []).filter((c) => !/^graphic novels?(?: collections)?$/i.test(c)) };
    }
    return b;
  });

  // --- 3. one entry per work ---------------------------------------------
  const groups = new Map();
  for (const b of fixed) {
    const key = keyOf(b);
    if (!key) continue;
    (groups.get(key) || groups.set(key, []).get(key)).push(b);
  }
  const drop = new Set();
  const replace = new Map();
  for (const [key, copies] of groups) {
    if (copies.length < 2) continue;
    const ordered = [...copies].sort((a, c) =>
      (rank[String(a.format).toUpperCase()] ?? 9) - (rank[String(c.format).toUpperCase()] ?? 9)
      || (c.collections || []).length - (a.collections || []).length
      || String(a.id).localeCompare(String(c.id)));
    const keep = ordered[0];
    const collections = [...new Set(ordered.flatMap((b) => b.collections || []))];
    const category = keep.category !== "General" ? keep.category : (ordered.find((b) => b.category !== "General")?.category || "General");
    replace.set(keep.id, { ...keep, collections, category, workKey: /^(?:CBR|CBZ)$/i.test(keep.format) ? keep.workKey : workKeyOf(keep), incomplete: false,
      author: keep.author || ordered.find((b) => b.author)?.author || "", series: keep.series || ordered.find((b) => b.series)?.series || "" });
    for (const other of ordered.slice(1)) { drop.add(other.id); stats.merged++; }
  }
  const out = fixed.filter((b) => !drop.has(b.id)).map((b) => {
    const r = replace.get(b.id);
    if (r) return r;
    const key = keyOf(b);
    return key && b.workKey !== workKeyOf(b) && !/^(?:CBR|CBZ)$/i.test(b.format) ? { ...b, workKey: workKeyOf(b), incomplete: false } : b;
  });
  return { rows: out, stats };
}
// </catalog-tidy>

function rebuildCatalog() {
  // Your own title/author corrections go in first so the tidy-up sees what
  // you see (a corrected copy and an uncorrected copy are then the same book).
  const corrected = catalog.filter((b) => !hiddenIds[b.id]).map((b) => {
    const t = titleFixes[b.id];
    const a = authorFixes[b.id];
    if (!t && !a) return b;
    return { ...b, ...(t ? { title: t, titleCorrected: true } : {}), ...(a ? { author: a, authorCorrected: true } : {}) };
  });
  const merged = tidyCatalog(corrected).rows.map(book => {
    const revision = downloadedCovers.get(book.id)?.revision;
    return revision ? { ...book, downloadedCover: revision } : book;
  });
  catalogBuffer = Buffer.from(JSON.stringify(merged));
  catalogGzip = gzipSync(catalogBuffer, { level: 6 });
  catalogEtag = `"${createHash("sha1").update(catalogBuffer).digest("hex").slice(0, 16)}"`;
}

let coverPersistTimer = null;
function scheduleCoverPersist() {
  coverCacheDirty = true;
  if (coverPersistTimer) return;
  coverPersistTimer = setTimeout(() => { coverPersistTimer = null; flushCoverCache(); }, 3000);
}

async function flushCoverCache() {
  if (!coverCacheDirty) return;
  coverCacheDirty = false;
  try {
    await mkdir(dataDir, { recursive: true });
    const tmp = join(dataDir, `.cover-cache.${process.pid}.tmp`);
    await writeFile(tmp, JSON.stringify(Object.fromEntries(coverCache)));
    await rename(tmp, coverCachePath);
  } catch (error) { console.error("Could not save cover cache:", error.message); }
}

async function saveTitleFixes() {
  try {
    await mkdir(dataDir, { recursive: true });
    const tmp = join(dataDir, `.title-fixes.${process.pid}.tmp`);
    await writeFile(tmp, JSON.stringify(titleFixes));
    await rename(tmp, titleFixPath);
  } catch (error) { console.error("Could not save title fixes:", error.message); }
}

async function saveHiddenIds() {
  try {
    await mkdir(dataDir, { recursive: true });
    const tmp = join(dataDir, `.hidden-ids.${process.pid}.tmp`);
    await writeFile(tmp, JSON.stringify(hiddenIds));
    await rename(tmp, hiddenIdsPath);
  } catch (error) { console.error("Could not save hidden ids:", error.message); }
}

async function saveAuthorFixes() {
  try {
    await mkdir(dataDir, { recursive: true });
    const tmp = join(dataDir, `.author-fixes.${process.pid}.tmp`);
    await writeFile(tmp, JSON.stringify(authorFixes));
    await rename(tmp, authorFixPath);
  } catch (error) { console.error("Could not save author fixes:", error.message); }
}

// Hide a book whose file is gone. The client has been calling /api/quarantine
// since the long-press sheet existed, but the endpoint was never implemented -
// so Delete failed silently. It does not touch Drive: the file is already gone
// in the case this exists for, and the catalogue is a static snapshot that
// cannot learn that. Recording the id here removes it from every rebuild.
async function quarantine(request, response) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 8192) { response.writeHead(413).end("too large"); return; }
  }
  let payload;
  try { payload = JSON.parse(body || "{}"); } catch { response.writeHead(400).end("bad JSON"); return; }

  const id = String(payload.id || "");
  if (!id || !/^[A-Za-z0-9_-]{10,100}$/.test(id)) {
    sendJson(response, 400, { error: "bad id" });
    return;
  }
  // Deliberately not checked against the catalogue: a book can be hidden after
  // the catalogue has already dropped it, and re-hiding must stay idempotent.
  if (payload.restore) {
    delete hiddenIds[id];
  } else {
    hiddenIds[id] = { at: new Date().toISOString(), reason: String(payload.reason || "deleted") };
  }
  await saveHiddenIds();
  rebuildCatalog();
  sendJson(response, 200, { ok: true, hidden: Object.keys(hiddenIds).length });
}

// Record a correction made from the library. An empty string clears a field
// and lets the scanner's own value show through again.
async function metaFix(request, response) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 8192) { response.writeHead(413).end("too large"); return; }
  }
  let payload;
  try { payload = JSON.parse(body || "{}"); } catch { response.writeHead(400).end("bad JSON"); return; }

  const id = String(payload.id || "");
  if (!id || !catalog.some((b) => b.id === id)) {
    response.writeHead(404, { "content-type": "application/json" })
      .end(JSON.stringify({ error: "unknown book" }));
    return;
  }

  const tidy = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, 300);
  let changed = false;
  if (Object.prototype.hasOwnProperty.call(payload, "title")) {
    const t = tidy(payload.title);
    if (t) titleFixes[id] = t; else delete titleFixes[id];
    changed = true;
    await saveTitleFixes();
  }
  if (Object.prototype.hasOwnProperty.call(payload, "author")) {
    const a = tidy(payload.author);
    if (a) authorFixes[id] = a; else delete authorFixes[id];
    changed = true;
    await saveAuthorFixes();
  }
  if (changed) rebuildCatalog();

  const book = catalog.find((b) => b.id === id);
  response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
    .end(JSON.stringify({
      ok: true, id,
      title: titleFixes[id] || (book && book.title) || "",
      author: authorFixes[id] || (book && book.author) || "",
      titleCorrected: Boolean(titleFixes[id]),
      authorCorrected: Boolean(authorFixes[id]),
    }));
}

// Resolve a cover (and canonical title) from Open Library. Undefined means
// the service is unavailable; null means it answered with no matching work.
async function resolveFromOpenLibrary(title, author) {
  const cleaned = title.replace(/\s*\((?:ISBN(?:-1[03])?:?\s*)?(?:97[89][ -]?)?[0-9 -]{9,16}[0-9X]\)\s*$/i, "").trim();
  const shortTitle = cleaned.split(/\s*:\s*/, 1)[0];
  const queries = author ? [...new Set([cleaned, shortTitle])] : [cleaned];
  let match = null;
  const deadline = AbortSignal.timeout(12000);
  for (const candidate of queries) {
    if (!candidate) continue;
    try {
      const query = new URLSearchParams({ title: candidate, fields: "title,author_name,cover_i", limit: "5", lang: "en" });
      if (author) query.set("author", author);
      const upstream = await fetch(`https://openlibrary.org/search.json?${query}`, {
        headers: { Accept: "application/json", "User-Agent": "TheReadingRoom/1.1 (personal library)" },
        signal: deadline,
      });
      if (!upstream.ok) return undefined;
      const { docs } = await upstream.json();
      if (!Array.isArray(docs)) return undefined;
      const wantedTitle = normalized(candidate);
      const wantedAuthor = normalized(author).replace(/ /g, "");
      const matches = docs.filter(doc => {
        const foundTitle = normalized(doc.title);
        const authorMatches = !wantedAuthor || (doc.author_name || []).some(name => normalized(name).replace(/ /g, "") === wantedAuthor);
        return authorMatches && (foundTitle === wantedTitle ||
          normalized(String(doc.title || "").split(/\s*:\s*/, 1)[0]) === wantedTitle ||
          (isTruncated(title) && foundTitle.startsWith(wantedTitle)));
      });
      const best = matches.find(doc => Number.isSafeInteger(doc.cover_i) && doc.cover_i > 0);
      if (best) return { coverId: best.cover_i, olTitle: best.title };
      if (!match && matches.length) match = { coverId: null, olTitle: matches[0].title };
    } catch { return undefined; }
  }
  return match;
}

const OL_FORMATS = new Set(["EPUB", "MOBI", "AZW", "AZW3", "KF8", "CBR", "CBZ", "FB2"]);

const isFreshMiss = (entry) => entry?.none === true &&
  (!entry.at || Date.now() - entry.at < NEGATIVE_COVER_TTL);

// Cover art extracted from the books themselves by rr-cover-extract.py.
// Open Library cannot match a title like "0f 8 - Gotham Knights #056", but the
// art is inside the file: an EPUB carries it in the archive, a CBZ's first
// page is it, a MOBI points at it with EXTH 201. Serving from disk turns each
// cover from a WAN redirect into a local read.
const COVER_ART_DIR = process.env.READING_ROOM_COVER_ART
  || "/mnt/seagate/ReadingRoom/covers";

const localCoverPath = (id) =>
  driveIdPattern.test(id) ? join(COVER_ART_DIR, `${id}.jpg`) : null;

// Generic app logos some EPUBs embed as their "cover" (Feedbooks, Calibre,
// a PDA icon). They are not covers, so fall through to the designed fallback.
const PLACEHOLDER_COVER_MD5 = new Set([
  "7e522607d655cc6e9ec077a2c9b39dfd",
  "9488fd1ce286ac72d8152552b4353894",
  "037cd2eb8839b58e20108f0199dbe2a1",
]);
const placeholderVerdict = new Map();
async function isPlaceholderCover(file, info) {
  const key = `${file}|${info.mtimeMs}|${info.size}`;
  if (placeholderVerdict.has(key)) return placeholderVerdict.get(key);
  let verdict = false;
  try { verdict = PLACEHOLDER_COVER_MD5.has(createHash("md5").update(await readFile(file)).digest("hex")); } catch { /* keep art */ }
  if (placeholderVerdict.size > 20000) placeholderVerdict.clear();
  placeholderVerdict.set(key, verdict);
  return verdict;
}

async function sendLocalCover(response, file) {
  if (!file) return false;
  let info;
  try {
    info = await stat(file);
    if (!info.isFile() || info.size < 256) return false;
  } catch { return false; }
  if (await isPlaceholderCover(file, info)) return false;
  response.writeHead(200, {
    "content-type": file.endsWith(".svg") ? "image/svg+xml" : "image/jpeg",
    "x-content-type-options": "nosniff",
    "content-length": info.size,
    // Was immutable for a year, on the reasoning that a Drive id addressed
    // fixed art. Ids are path-derived now and the art behind one can be
    // re-extracted or regenerated, so a year-long pin strands the old image
    // in every browser that saw it. A day, then revalidate: a 304 is cheap.
    "cache-control": "public, max-age=86400, must-revalidate",
  });
  createReadStream(file).pipe(response);
  return true;
}

async function cover(response, url) {
  const title = (url.searchParams.get("title") || "").slice(0, 180).trim();
  const author = (url.searchParams.get("author") || "").slice(0, 100).trim();
  const id = url.searchParams.get("id") || "";
  const format = (url.searchParams.get("format") || "").toUpperCase();
  if (!title) { response.writeHead(400).end("Missing title"); return; }

  const downloaded = downloadedCovers.get(id);
  if (downloaded && await sendLocalCover(response, downloaded.path)) return;
  if (await sendLocalCover(response, localCoverPath(id))) return;

  const key = `${normalized(title)}|${normalized(author)}`;
  const cached = coverCache.get(key);
  if (cached?.coverId) {
    response.writeHead(302, {
      location: `https://covers.openlibrary.org/b/id/${cached.coverId}-M.jpg`,
      "cache-control": "public, max-age=604800",
    }).end();
    return;
  }
  const added = id && /^L[0-9a-f]{40}$/.test(id) ? catalog.find(book => book.id === id)?.modified : null;
  const recentlyImported = added && Date.now() - Date.parse(added) < 7 * 86400_000;
  if (isFreshMiss(cached) && (cached.coverMatcher === 2 || !recentlyImported)) {
    response.writeHead(404, { "cache-control": "public, max-age=300" }).end("Cover unavailable");
    return;
  }

  const resolved = await resolveFromOpenLibrary(title, author);
  if (resolved?.coverId) {
    coverCache.set(key, { coverId: resolved.coverId });
    scheduleCoverPersist();
    response.writeHead(302, {
      location: `https://covers.openlibrary.org/b/id/${resolved.coverId}-M.jpg`,
      "cache-control": "public, max-age=604800",
    }).end();
    return;
  }
  if (resolved === undefined) {
    response.writeHead(503, { "cache-control": "no-store" }).end("Cover search temporarily unavailable");
    return;
  }
  coverCache.set(key, { none: true, at: Date.now(), coverMatcher: 2 });
  scheduleCoverPersist();
  response.writeHead(404, { "cache-control": "public, max-age=300" }).end("Cover unavailable");
}

const downloadedCoverPath = (id, extension = "jpg") => join(downloadedCoverDir, `${id}.${extension}`);
const coverRevision = info => String(info.mtimeMs);

async function loadDownloadedCovers() {
  let entries;
  try { entries = await readdir(downloadedCoverDir, { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  for (const entry of entries) {
    const extension = extname(entry.name);
    const id = basename(entry.name, extension);
    if (!entry.isFile() || ![".jpg", ".svg"].includes(extension) || !driveIdPattern.test(id)) continue;
    const path = join(downloadedCoverDir, entry.name);
    const revision = coverRevision(await stat(path));
    if (Number(downloadedCovers.get(id)?.revision || 0) <= Number(revision)) downloadedCovers.set(id, { revision, path });
  }
}

async function appleBooksCoverResults(title, author) {
  const term = `${title.replace(/[^\p{L}\p{N}]+/gu, " ")} ${author}`.trim();
  const query = new URLSearchParams({ term, entity: "ebook", country: "ca", limit: "24" });
  try {
    const response = await fetch(`https://itunes.apple.com/search?${query}`, { signal: AbortSignal.timeout(8500) });
    if (!response.ok) return undefined;
    const { results } = await response.json();
    if (!Array.isArray(results)) return undefined;
    return results.flatMap(book => {
      if (!book.trackName || !book.artworkUrl100) return [];
      let image;
      try { image = new URL(book.artworkUrl100); } catch { return []; }
      if (!image || image.protocol !== "https:" || !/^is\d+-ssl\.mzstatic\.com$/.test(image.hostname) ||
          !image.pathname.endsWith("/100x100bb.jpg")) return [];
      const preview = image.href;
      image.pathname = image.pathname.replace(/100x100bb\.jpg$/, "500x500bb.jpg");
      return [{ title: book.trackName, author: book.artistName || "", source: "Apple Books", preview, url: image.href }];
    });
  } catch { return undefined; }
}

async function findAppleBooksCover(title, author) {
  const results = await appleBooksCoverResults(title, author);
  if (!results) return undefined;
  const match = results.find(book => normalized(book.title) === normalized(title) &&
    (!author || normalized(book.author) === normalized(author) ||
     book.author.split(/\s+&\s+/).some(name => normalized(name) === normalized(author))));
  return match?.url ?? null;
}

async function openLibraryCoverResults(title, author) {
  const titleTerms = coverWords(title).slice(0, 10);
  const authorTerms = coverWords(author).slice(0, 5);
  const any = words => words.join(" OR ");
  const query = new URLSearchParams({ fields: "title,author_name,cover_i", limit: "22", lang: "en" });
  if (titleTerms.length) {
    const byAuthor = authorTerms.length ? ` AND author:(${any(authorTerms.map(word => word.length >= 4 ? `${word.slice(0, -1)}*` : word))})` : "";
    query.set("q", `title:(${any(titleTerms)})${byAuthor}`);
  } else {
    query.set("title", title);
    if (author) query.set("author", author);
  }
  try {
    const response = await fetch(`https://openlibrary.org/search.json?${query}`, {
      headers: { Accept: "application/json", "User-Agent": "TheReadingRoom/1.1 (personal library)" },
      signal: AbortSignal.timeout(8500),
    });
    if (!response.ok) return undefined;
    const { docs } = await response.json();
    return docs.map(doc => ({
      title: doc.title, author: doc.author_name?.join(" & ") || "", source: "Open Library",
      preview: `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg?default=false`,
      url: `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg?default=false`,
    })).filter((_, index) => typeof docs[index].title === "string" && Number.isSafeInteger(docs[index].cover_i) && docs[index].cover_i > 0);
  } catch { return undefined; }
}

function coverWords(value) {
  return normalized(value).split(" ").filter(word => word.length > 1 && !["the", "of", "and", "an", "by"].includes(word));
}

function similarCoverWord(left, right) {
  if (left === right) return true;
  if (Math.min(left.length, right.length) < 4 || Math.abs(left.length - right.length) > 1) return false;
  let index = 0;
  while (left[index] === right[index]) index++;
  if (left.length === right.length) {
    return left.slice(index + 1) === right.slice(index + 1) ||
      (left[index] === right[index + 1] && left[index + 1] === right[index] && left.slice(index + 2) === right.slice(index + 2));
  }
  const [longer, shorter] = left.length > right.length ? [left, right] : [right, left];
  return longer.slice(index + 1) === shorter.slice(index);
}

function rankCoverResults(results, title, author) {
  const titleWords = coverWords(title);
  const authorWords = coverWords(author);
  const seen = new Set();
  return results.map(cover => {
    const words = coverWords(cover.title);
    const names = coverWords(cover.author);
    const titleHits = titleWords.filter(word => words.some(other => similarCoverWord(word, other))).length;
    const authorHits = authorWords.filter(word => names.some(other => similarCoverWord(word, other))).length;
    if (!titleHits || titleHits / titleWords.length < 0.5 || authorHits < Math.min(authorWords.length, 2)) return null;
    const score = 4 * titleHits / titleWords.length + 2 * titleHits / words.length +
      (authorWords.length ? 3 * authorHits / authorWords.length : 0);
    return { cover, score };
  }).filter(Boolean).sort((left, right) => right.score - left.score)
    .map(({ cover }) => cover).filter(cover => {
      if (seen.has(cover.url)) return false;
      seen.add(cover.url);
      return true;
    }).slice(0, 8);
}

const generatedStyles = [
  { label: "Library cloth", background: "#253c39", ink: "#f6e8c8", accent: "#bc9862" },
  { label: "Ink and paper", background: "#ece0c5", ink: "#242a38", accent: "#876335" },
  { label: "Midnight", background: "#282238", ink: "#fff2dd", accent: "#b592c1" },
];

function generatedCover(title, author, { background, ink, accent }) {
  const wrap = (text, width, limit) => {
    const lines = [];
    let line = "";
    for (const word of Array.from(text).slice(0, 200).join("").trim().split(/\s+/)) {
      if (line && Array.from(line + " " + word).length > width) { lines.push(line); line = ""; }
      line = line ? line + " " + word : word;
    }
    if (line) lines.push(line);
    if (lines.length > limit) lines[limit - 1] += "…";
    return lines.slice(0, limit);
  };
  const lines = wrap(title, 21, 7);
  const titleSize = lines.length > 4 ? 23 : 29;
  const text = (value, y, size, color) => {
    const measure = Array.from(value).length * size * 0.55;
    const fit = measure > 240 ? ' textLength="240" lengthAdjust="spacingAndGlyphs"' : "";
    return `<text x="150" y="${y}" font-size="${size}" fill="${color}"${fit}>${escapeHtml(value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ""))}</text>`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450">
    <path fill="${background}" d="M0 0h300v450H0z"/><rect x="15" y="15" width="270" height="420" fill="none" stroke="${accent}"/>
    <path d="M96 94h108M104 353h92" fill="none" stroke="${accent}"/>
    <g font-family="Georgia, serif" text-anchor="middle">
    ${lines.map((line, index) => text(line, 220 + (index - (lines.length - 1) / 2) * (titleSize + 6), titleSize, ink)).join("")}
    ${wrap(author, 30, 2).map((line, index) => text(line, 385 + index * 19, 17, ink)).join("")}
    </g></svg>`;
}

async function suggestBookCovers(id, title, author, book, response) {
  const [openLibrary, apple] = await Promise.all([openLibraryCoverResults(title, author), appleBooksCoverResults(title, author)]);
  let online = rankCoverResults([...(openLibrary || []), ...(apple || [])], title, author);
  if (!online.length) {
    const words = coverWords(title).sort((left, right) => right.length - left.length);
    if (words.length > 2) {
      const shorter = words.slice(0, Math.max(2, Math.floor(words.length * 0.7))).join(" ");
      const relaxed = await appleBooksCoverResults(shorter, "");
      online = rankCoverResults(relaxed || [], title, author);
    }
  }
  const options = [
    ...online,
    ...generatedStyles.map(style => {
      const svg = generatedCover(titleFixes[id] || book.title, authorFixes[id] || book.author || "", style);
      return { title: style.label, author: "", source: "Generated", svg, preview: `data:image/svg+xml,${encodeURIComponent(svg)}` };
    }),
  ];
  const expires = Date.now() + 20 * 60_000;
  for (const [key, value] of coverChoices) if (value.expires < Date.now() || coverChoices.size > 512) coverChoices.delete(key);
  sendJson(response, 200, { unavailable: !openLibrary && !apple, choices: options.map(option => {
    const key = randomBytes(16).toString("hex");
    coverChoices.set(key, { id, expires, url: option.url, svg: option.svg });
    return { key, title: option.title, author: option.author, source: option.source, preview: option.preview };
  }) });
}

function jpegHasCoverDimensions(bytes) {
  if (bytes.length < 256 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at++] !== 0xff) return false;
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (at + 7 >= bytes.length || marker === 0xda) return false;
    const length = bytes.readUInt16BE(at);
    if (length < 2 || at + length > bytes.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      return length >= 8 && bytes.readUInt16BE(at + 3) >= 64 && bytes.readUInt16BE(at + 5) >= 64;
    }
    at += length;
  }
  return false;
}

async function fetchCoverBytes(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (response.status === 404) return null;
    if (!response.ok || !response.body) return undefined;
    const parts = [];
    let bytes = 0;
    for await (const part of response.body) {
      bytes += part.length;
      if (bytes > 4 * 1024 * 1024) return null;
      parts.push(part);
    }
    const image = Buffer.concat(parts, bytes);
    return jpegHasCoverDimensions(image) ? image : null;
  } catch { return undefined; }
}

async function downloadCover(request, response) {
  if (request.method !== "POST") { response.writeHead(405, { allow: "POST" }).end(); return; }
  let payload;
  try { payload = JSON.parse(await readSmallBody(request)); }
  catch { sendJson(response, 400, { error: "Could not read the book details." }); return; }
  const { id, title, author, action, choice } = payload || {};
  const book = typeof id === "string" && driveIdPattern.test(id) && !hiddenIds[id] && catalog.find(book => book.id === id);
  if (!book) {
    sendJson(response, 404, { error: "This book is no longer in the library." });
    return;
  }
  if (typeof title !== "string" || !title.trim() || title.length > 400 ||
      (author !== undefined && (typeof author !== "string" || author.length > 250))) {
    sendJson(response, 400, { error: "Check the book’s title and author in Update Metadata." });
    return;
  }
  if (action === "suggest") {
    await suggestBookCovers(id, title.trim(), (author || "").trim(), book, response);
    return;
  }
  const selected = choice && coverChoices.get(choice);
  if (choice && (!selected || selected.id !== id || selected.expires < Date.now())) {
    sendJson(response, 409, { error: "This cover choice expired. Search again." });
    return;
  }
  if (coverDownloads.has(id)) { sendJson(response, 409, { error: "A cover search is already running for this book." }); return; }
  coverDownloads.add(id);
  try {
    let image;
    if (selected) {
      image = selected.svg || await fetchCoverBytes(selected.url);
      if (!image) {
        sendJson(response, 502, { error: "Could not download this cover. Try another option." });
        return;
      }
    } else {
      const found = await resolveFromOpenLibrary(title.trim(), (author || "").trim());
      const primary = found?.coverId
        ? await fetchCoverBytes(`https://covers.openlibrary.org/b/id/${found.coverId}-L.jpg?default=false`)
        : found === undefined ? undefined : null;
      image = primary;
      if (!image) {
        const alternate = await findAppleBooksCover(title.trim(), (author || "").trim());
        image = alternate ? await fetchCoverBytes(alternate) : alternate;
        if (!image) {
          const unavailable = image === undefined || primary === undefined;
          sendJson(response, unavailable ? 503 : 404, { error: unavailable
            ? "A cover source is temporarily unavailable. Try again."
            : "No matching cover found. Check the title and author in Update Metadata." });
          return;
        }
      }
    }
    await mkdir(downloadedCoverDir, { recursive: true });
    const path = downloadedCoverPath(id, selected?.svg ? "svg" : "jpg");
    const temp = `${path}.${process.pid}.tmp`;
    try {
      await writeFile(temp, image);
      const revision = coverRevision(await stat(temp));
      await rename(temp, path);
      downloadedCovers.set(id, { revision, path });
      rebuildCatalog();
      sendJson(response, 200, { revision });
    } finally {
      await unlink(temp).catch(() => {});
    }
  } finally {
    coverDownloads.delete(id);
  }
}

// Background warmer: fills the cover cache and repairs truncated titles.
// Runs a few workers behind a shared rate limit, so a large catalogue finishes
// in minutes rather than hours without hammering Open Library.
async function runWarmer() {
  const seen = new Set();
  const work = [];
  for (const b of catalog) {
    if (!OL_FORMATS.has(b.format)) continue;
    const key = `${normalized(b.title)}|${normalized(b.author)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cached = coverCache.get(key);
    if (cached?.coverId || isFreshMiss(cached)) continue;
    work.push({ key, id: b.id, title: b.title, author: b.author });
  }
  if (!work.length) { console.log("Cover cache already warm."); return; }

  warmerProgress.total = work.length;
  warmerProgress.done = 0;
  warmerProgress.running = true;
  console.log(`Warming ${work.length} covers (${WARMER_CONCURRENCY} workers, ${WARMER_PER_SECOND}/s)…`);

  const spacing = 1000 / WARMER_PER_SECOND;
  let nextSlot = Date.now();
  const takeSlot = async () => {
    const now = Date.now();
    const at = Math.max(now, nextSlot);
    nextSlot = at + spacing;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  };

  let cursor = 0;
  const worker = async () => {
    while (cursor < work.length && !shuttingDown) {
      const item = work[cursor];
      cursor += 1;
      await takeSlot();
      const resolved = await resolveFromOpenLibrary(item.title, item.author);
      if (resolved !== undefined) {
        coverCache.set(item.key,
          resolved?.coverId ? { coverId: resolved.coverId } : { none: true, at: Date.now(), coverMatcher: 2 });
        scheduleCoverPersist();
      }
      if (resolved?.olTitle && isTruncated(item.title) && !titleFixes[item.id]) {
        const stem = item.title.replace(/[\s(_]+$/, "").trim();
        if (normalized(resolved.olTitle).startsWith(normalized(stem)) &&
            resolved.olTitle.length > stem.length) {
          titleFixes[item.id] = resolved.olTitle;
          warmerProgress.fixes += 1;
          if (warmerProgress.fixes % 10 === 0) { await saveTitleFixes(); rebuildCatalog(); }
        }
      }
      warmerProgress.done += 1;
      if (warmerProgress.done % 250 === 0) {
        console.log(`  covers: ${warmerProgress.done}/${work.length}`);
      }
    }
  };
  await Promise.all(Array.from({ length: WARMER_CONCURRENCY }, worker));
  if (warmerProgress.fixes) { await saveTitleFixes(); rebuildCatalog(); }
  await flushCoverCache();
  warmerProgress.running = false;
  console.log(`Warmer done. Repaired ${warmerProgress.fixes} truncated titles.`);
}

// ---------------------------------------------------------------------------
// Shared page chrome for the server-rendered pages (/stats, /connect)
// ---------------------------------------------------------------------------
function pageShell(title, subtitle, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#f3efe5">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<title>The Reading Room — ${escapeHtml(title)}</title>
${appCssHref ? `<link rel="preload" as="style" href="${appCssHref}">` : ""}
<style>
:root{--paper:#f3efe5;--paper-2:#e8e2d3;--ink:#26332f;--muted:#6f776f;--sage:#819387;--line:#d3ccbb;--white:#fffdf7}
@media(prefers-color-scheme:dark){:root{--paper:#171918;--paper-2:#1e2220;--ink:#e8e4d8;--muted:#9aa39c;--sage:#819387;--line:#2c3230;--white:#1e2220}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);
 font:16px/1.55 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
 -webkit-font-smoothing:antialiased}
a{color:inherit}
.topbar{display:flex;align-items:center;gap:12px;padding:16px 24px;border-bottom:1px solid var(--line);
 background:var(--white);position:sticky;top:0;z-index:5}
.mark{width:34px;height:34px;border-radius:10px;background:var(--ink);color:var(--white);
 display:grid;place-items:center;font-weight:700;font-size:17px;flex:none}
.brand strong{display:block;font-size:15px;letter-spacing:-.01em}
.brand small{display:block;font-size:10px;letter-spacing:.14em;color:var(--muted);text-transform:uppercase}
.topbar nav{margin-left:auto;display:flex;gap:6px}
.topbar nav a{padding:7px 14px;border-radius:999px;text-decoration:none;font-size:13.5px;
 border:1px solid transparent;color:var(--muted)}
.topbar nav a:hover{background:var(--paper-2);color:var(--ink)}
.topbar nav a[aria-current]{background:var(--ink);color:var(--white)}
.wrap{max-width:960px;margin:0 auto;padding:36px 24px 72px}
.eyebrow{margin:0 0 6px;font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--sage)}
h1{font-size:clamp(28px,5vw,40px);line-height:1.1;margin:0 0 8px;letter-spacing:-.02em}
.lede{margin:0 0 32px;color:var(--muted);max-width:60ch}
h2{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--sage);margin:0 0 12px}
.cards{display:grid;grid-template-columns:repeat(6,1fr);gap:12px;margin-bottom:36px}
@media(max-width:900px){.cards{grid-template-columns:repeat(3,1fr)}}
@media(max-width:520px){.cards{grid-template-columns:repeat(2,1fr)}}
.card{background:var(--white);border:1px solid var(--line);border-radius:14px;padding:16px 18px}
.card b{display:block;font-size:29px;line-height:1.1;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.card span{display:block;margin-top:4px;font-size:12.5px;color:var(--muted)}
.panel{background:var(--white);border:1px solid var(--line);border-radius:16px;padding:22px 24px;margin-bottom:20px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:20px;align-items:start}
@media(max-width:720px){.grid2{grid-template-columns:1fr}}
.bars{display:grid;gap:9px}
.bar{display:grid;grid-template-columns:1fr auto;gap:10px;align-items:center;font-size:14px}
.bar i{grid-column:1/-1;height:5px;border-radius:3px;background:var(--paper-2);display:block;overflow:hidden}
.bar i em{display:block;height:100%;background:var(--sage);border-radius:3px}
.bar span{color:var(--muted);font-variant-numeric:tabular-nums;font-size:13px}
.rows{list-style:none;margin:0;padding:0;display:grid;gap:2px}
.rows li{display:flex;gap:12px;align-items:baseline;padding:7px 0;border-bottom:1px solid var(--line)}
.rows li:last-child{border-bottom:0}
.rows li .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rows li .m{color:var(--muted);font-size:12.5px;white-space:nowrap}
.muted{color:var(--muted)}
.empty{color:var(--muted);font-size:14.5px;padding:6px 0}
footer{max-width:960px;margin:0 auto;padding:0 24px 48px;color:var(--muted);font-size:12.5px}
</style></head><body>
<header class="topbar"><span class="mark">R</span><span class="brand"><strong>The Reading Room</strong>
<small>Private digital library</small></span>
<nav><a href="/">Library</a><a href="/stats"${title === "Stats" ? ' aria-current="page"' : ""}>Stats</a>
<a href="/connect"${title === "Connect" ? ' aria-current="page"' : ""}>Phone</a></nav></header>
<main class="wrap"><p class="eyebrow">${escapeHtml(subtitle)}</p>${body}</main>
<footer>The Reading Room ${APP_VERSION} · covers enriched by
<a href="https://openlibrary.org" target="_blank" rel="noreferrer">Open Library</a></footer>
</body></html>`;
}

// ---------------------------------------------------------------------------
// /stats
// ---------------------------------------------------------------------------
const DAY = 24 * 60 * 60 * 1000;
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

function streaks(states) {
  const days = new Set(states.filter((s) => s.lastOpened).map((s) => dayKey(s.lastOpened)));
  if (!days.size) return { current: 0, longest: 0, days: 0 };
  const sorted = [...days].sort();
  let longest = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = (Date.parse(sorted[i]) - Date.parse(sorted[i - 1])) / DAY;
    run = gap === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  let current = 0;
  const today = Date.parse(dayKey(Date.now()));
  if (days.has(dayKey(today)) || days.has(dayKey(today - DAY))) {
    let cursor = days.has(dayKey(today)) ? today : today - DAY;
    while (days.has(dayKey(cursor))) { current += 1; cursor -= DAY; }
  }
  return { current, longest, days: days.size };
}

function barList(counts, limit = 8) {
  const entries = Object.entries(counts).filter(([k]) => k).sort((a, b) => b[1] - a[1]).slice(0, limit);
  if (!entries.length) return `<p class="empty">Nothing here yet.</p>`;
  const top = entries[0][1] || 1;
  return `<div class="bars">${entries.map(([label, value]) => `<div class="bar">
<span style="color:var(--ink);flex:1">${escapeHtml(label)}</span><span>${value.toLocaleString()}</span>
<i><em style="width:${Math.max(3, (value / top) * 100)}%"></em></i></div>`).join("")}</div>`;
}

function statsPage() {
  const states = [...libraryState.values()];
  const finished = states.filter((s) => s.status === "finished");
  const reading = states.filter((s) => s.status === "reading");
  const favorites = states.filter((s) => s.favorite).length;
  const streak = streaks(states);

  const formats = {};
  const categories = {};
  const authors = {};
  const collections = {};
  const seriesSet = new Set();
  let readable = 0;
  for (const b of catalog) {
    formats[b.format] = (formats[b.format] || 0) + 1;
    categories[b.category] = (categories[b.category] || 0) + 1;
    if (b.author) authors[b.author] = (authors[b.author] || 0) + 1;
    for (const c of b.collections || []) collections[c] = (collections[c] || 0) + 1;
    if (b.series) seriesSet.add(b.series);
    if (OL_FORMATS.has(b.format) || b.format === "PDF") readable += 1;
  }

  const byId = new Map(catalog.map((b) => [b.id,
    { ...b, title: titleFixes[b.id] || b.title, author: authorFixes[b.id] || b.author }]));
  const label = (s) => {
    const book = byId.get(s.bookId);
    return book ? `${book.title}${book.author ? ` — ${book.author}` : ""}` : s.bookId;
  };
  const when = (ms) => {
    if (!ms) return "";
    const days = Math.floor((Date.now() - ms) / DAY);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 30) return `${days} days ago`;
    return new Date(ms).toLocaleDateString(undefined, { month: "short", year: "numeric" });
  };
  const listOf = (items, empty) => (items.length
    ? `<ul class="rows">${items.map((s) => `<li><span class="t">${escapeHtml(label(s))}</span>
<span class="m">${escapeHtml(when(s.lastOpened))}</span></li>`).join("")}</ul>`
    : `<p class="empty">${empty}</p>`);

  const recent = states.filter((s) => s.lastOpened)
    .sort((a, b) => b.lastOpened - a.lastOpened).slice(0, 10);
  const inProgress = reading.slice()
    .sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0)).slice(0, 10);
  const doneRecently = finished.slice()
    .sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0)).slice(0, 10);

  const coversKnown = [...coverCache.values()].filter((v) => v.coverId).length;
  const warmNote = warmerProgress.running
    ? `Looking up covers — ${warmerProgress.done.toLocaleString()} of ${warmerProgress.total.toLocaleString()} done.`
    : `${coversKnown.toLocaleString()} covers matched from Open Library.`;

  const body = `
<h1>Your reading room</h1>
<p class="lede">${catalog.length.toLocaleString()} titles across ${Object.keys(categories).length}
categories, ${seriesSet.size.toLocaleString()} series and
${Object.keys(authors).length.toLocaleString()} authors. ${escapeHtml(warmNote)}</p>

<div class="cards">
<div class="card"><b>${catalog.length.toLocaleString()}</b><span>books in the library</span></div>
<div class="card"><b>${finished.length.toLocaleString()}</b><span>finished</span></div>
<div class="card"><b>${reading.length.toLocaleString()}</b><span>in progress</span></div>
<div class="card"><b>${favorites.toLocaleString()}</b><span>favourites</span></div>
<div class="card"><b>${streak.current}</b><span>day streak${streak.longest > streak.current ? ` · best ${streak.longest}` : ""}</span></div>
<div class="card"><b>${readable.toLocaleString()}</b><span>readable in the browser</span></div>
</div>

<div class="grid2">
<section class="panel"><h2>Continue reading</h2>${listOf(inProgress, "Nothing in progress — open a book to start.")}</section>
<section class="panel"><h2>Recently finished</h2>${listOf(doneRecently, "No finished books yet.")}</section>
</div>

<section class="panel"><h2>Recently opened</h2>${listOf(recent, "Nothing opened yet.")}</section>

<div class="grid2">
<section class="panel"><h2>By format</h2>${barList(formats)}</section>
<section class="panel"><h2>By category</h2>${barList(categories)}</section>
</div>
<div class="grid2">
<section class="panel"><h2>Most-collected authors</h2>${barList(authors)}</section>
<section class="panel"><h2>Collections</h2>${barList(collections)}</section>
</div>`;
  return pageShell("Stats", "Library & reading stats", body);
}

// ---------------------------------------------------------------------------
// /connect — pair a phone or tablet without typing an IP address
// ---------------------------------------------------------------------------
function connectPage(request) {
  // Tailscale Serve forwards the original tailnet hostname to this localhost
  // service. Reuse it for a QR code without trusting arbitrary Host content.
  const authority = String(request.headers.host || "").replace(/[^A-Za-z0-9.:[\]-]/g, "");
  const isTailscaleHost = /\.ts\.net(?::\d+)?$/i.test(authority);
  const forwardedProto = String(request.headers["x-forwarded-proto"] || "").toLowerCase();
  const protocol = isTailscaleHost || forwardedProto === "https" ? "https" : "http";
  const publicUrl = authority ? `${protocol}://${authority}` : "";
  if (!publicUrl) {
    return pageShell("Connect", "Read on your phone", `<h1>Open through Tailscale</h1>
<p class="lede">Run <code>sudo tailscale serve status</code> on the Pi to see this library's
private HTTPS address.</p>`);
  }
  const panel = (heading, url, note) => `<section class="panel" style="text-align:center">
<h2>${heading}</h2>
<div style="margin:6px 0 14px">${qrSvg(url, { size: 232 })}</div>
<p style="margin:0;font-size:15px;font-variant-numeric:tabular-nums"><code>${escapeHtml(url)}</code></p>
<p class="muted" style="margin:8px 0 0;font-size:13px">${note}</p></section>`;

  return pageShell("Connect", "Read on your phone", `
<h1>Point your camera here</h1>
<p class="lede">Connect Tailscale on the iPhone, scan the code, then use
<b>Share → Add to Home Screen</b> to keep the library one tap away.</p>
${panel("Scan to open", publicUrl, "Private to devices permitted by your Tailscale network.")}
<section class="panel"><h2>If it doesn't connect</h2>
<ul class="rows">
<li><span class="t">Confirm Tailscale shows connected on both the Pi and iPhone.</span></li>
<li><span class="t">Keep the Pi powered on and connected to the internet.</span></li>
<li><span class="t">On the Pi, check <code>sudo systemctl status reading-room</code>.</span></li>
</ul></section>`);
}

// ---------------------------------------------------------------------------
// Static assets (cached in memory, ETag + immutable hashed assets)
// ---------------------------------------------------------------------------
const mimeTypes = {
  ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg",
  ".svg": "image/svg+xml", ".wasm": "application/wasm", ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json; charset=utf-8", ".txt": "text/plain; charset=utf-8",
};
const GZIP_TYPES = new Set([".css", ".html", ".js", ".json", ".map", ".svg", ".webmanifest", ".txt"]);
const HASHED_ASSET = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;
const OVERLAY_ASSET = /(reader-fix|read-aloud)\.(css|js)$/;

const staticCache = new Map();       // relative path -> entry

function respond(request, response, entry, extraHeaders = {}) {
  if (request.headers["if-none-match"] === entry.etag) {
    response.writeHead(304, { etag: entry.etag, "cache-control": entry.cacheControl });
    response.end();
    return;
  }
  const useGzip = entry.gzip && acceptsGzip(request);
  const payload = useGzip ? entry.gzip : entry.buffer;
  const headers = {
    "content-type": entry.type,
    "content-length": payload.length,
    "cache-control": entry.cacheControl,
    etag: entry.etag,
    ...extraHeaders,
  };
  if (entry.gzip) headers.vary = "Accept-Encoding";
  if (useGzip) headers["content-encoding"] = "gzip";
  response.writeHead(200, headers);
  response.end(request.method === "HEAD" ? undefined : payload);
}

function makeEntry(buffer, type, cacheControl, compress = true) {
  const gzip = compress && buffer.length > 512 ? gzipSync(buffer, { level: 6 }) : null;
  return {
    buffer,
    gzip: gzip && gzip.length < buffer.length ? gzip : null,
    type,
    cacheControl,
    etag: `"${createHash("sha1").update(buffer).digest("hex").slice(0, 16)}"`,
  };
}

async function serveFile(request, response, pathname) {
  const relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const safePath = normalize(relative);
  const filePath = resolve(siteRoot, safePath);
  if (filePath !== siteRoot && !filePath.startsWith(`${siteRoot}/`)) {
    response.writeHead(403).end("Forbidden");
    return;
  }

  const cached = staticCache.get(safePath);
  if (cached) { respond(request, response, cached); return; }

  try {
    await access(filePath);
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("Not a file");
    const ext = extname(filePath).toLowerCase();
    const type = mimeTypes[ext] || "application/octet-stream";
    // Files added on top of the build are edited by hand, so they must always
    // be revalidated — a stale copy here is invisible and very confusing.
    const overlay = OVERLAY_ASSET.test(safePath);
    const immutable = !overlay && safePath.startsWith("assets/") && HASHED_ASSET.test(safePath);
    const cacheControl = safePath === "index.html" || overlay ? "no-cache"
      : immutable ? "public, max-age=31536000, immutable" : "public, max-age=3600";

    if (info.size <= STATIC_CACHE_MAX_BYTES) {
      const entry = makeEntry(await readFile(filePath), type, cacheControl, GZIP_TYPES.has(ext));
      staticCache.set(safePath, entry);
      respond(request, response, entry);
      return;
    }
    // Too large to hold in memory: stream it straight through.
    response.writeHead(200, { "content-type": type, "content-length": info.size, "cache-control": cacheControl });
    if (request.method === "HEAD") response.end();
    else createReadStream(filePath).pipe(response);
  } catch {
    // Unknown path: hand back the app shell so client-side routing works.
    let shell = staticCache.get("index.html");
    if (!shell) {
      try {
        shell = makeEntry(await readFile(join(siteRoot, "index.html")), "text/html; charset=utf-8", "no-cache");
        staticCache.set("index.html", shell);
      } catch {
        response.writeHead(404).end("Not found");
        return;
      }
    }
    respond(request, response, shell);
  }
}

// ---------------------------------------------------------------------------
// Book proxy (Google Drive)
// ---------------------------------------------------------------------------
const bookMimeTypes = {
  EPUB: "application/epub+zip", MOBI: "application/x-mobipocket-ebook",
  AZW: "application/vnd.amazon.ebook", AZW3: "application/vnd.amazon.ebook",
  KF8: "application/vnd.amazon.ebook", PDF: "application/pdf",
  CBR: "application/x-cbr", CBZ: "application/vnd.comicbook+zip",
  TXT: "text/plain; charset=utf-8", DOC: "application/msword",
  DOCX: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", RTF: "application/rtf",
};

// The scanner maps stable book identifiers to local files.
const LOCAL_FILE_MAP = process.env.READING_ROOM_LOCAL_MAP
  || "/mnt/seagate/ReadingRoom/local-files.json";
let localMapCache = { at: 0, map: {} };

async function localBookPath(id) {
  if (Date.now() - localMapCache.at > 30000) {
    try {
      localMapCache = { at: Date.now(), map: JSON.parse(await readFile(LOCAL_FILE_MAP, "utf8")) };
    } catch { localMapCache = { at: Date.now(), map: {} }; }
  }
  return localMapCache.map[id] || null;
}

async function sendLocalBook(request, response, file, mimeType) {
  const info = await stat(file);
  // Validators, so a book opened again costs a 304 rather than the whole file.
  // Without them every reopen after five minutes re-sent it in full - 31 MB for
  // the Naipaul, 73 MB for the Patterson. The iPhone app's shelf uses the same
  // tag to check its copy is current.
  const etag = `"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
  const lastModified = new Date(info.mtimeMs).toUTCString();
  const base = { "content-type": mimeType, "accept-ranges": "bytes",
                 "cache-control": "private, max-age=300", etag, "last-modified": lastModified };
  if (!request.headers.range) {
    const tags = String(request.headers["if-none-match"] || "").split(",").map((tag) => tag.trim());
    const since = Date.parse(String(request.headers["if-modified-since"] || ""));
    const unchanged = request.headers["if-none-match"]
      ? tags.includes(etag) || tags.includes("*")
      : Number.isFinite(since) && Math.floor(info.mtimeMs / 1000) * 1000 <= since;
    if (unchanged) {
      response.writeHead(304, { etag, "last-modified": lastModified, "cache-control": base["cache-control"] });
      response.end();
      return;
    }
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || "");
  if (range) {
    let start = range[1] === "" ? null : Number(range[1]);
    let end = range[2] === "" ? null : Number(range[2]);
    if (start === null) { start = Math.max(0, info.size - (end || 0)); end = info.size - 1; }
    if (end === null || end >= info.size) end = info.size - 1;
    if (Number.isFinite(start) && Number.isFinite(end) && start <= end) {
      response.writeHead(206, { ...base, "content-length": end - start + 1,
        "content-range": `bytes ${start}-${end}/${info.size}` });
      createReadStream(file, { start, end }).pipe(response);
      return;
    }
    response.writeHead(416, { ...base, "content-range": `bytes */${info.size}` }).end();
    return;
  }
  response.writeHead(200, { ...base, "content-length": info.size });
  createReadStream(file).pipe(response);
}

// ---------------------------------------------------------------------------
// Reference Room
//
// The Reference Room is the same app run a second time over a technical
// library (/opt/reference-room). Home Books shows it as a second library: its
// catalogue is served here with every id prefixed "ref-", so reading state,
// highlights and the phone's offline shelf can never collide with a Reading
// Room book, and its files are read straight off the Seagate like the other
// service does (almost none of them are shared on Drive).
// ---------------------------------------------------------------------------
const referenceCatalogPath = process.env.REFERENCE_ROOM_CATALOG || "/opt/reference-room/current/site/catalog.json";
const referenceRoot = resolve(process.env.REFERENCE_ROOM_LIBRARY || "/mnt/seagate/Reference Room Library");
let reference = { mtime: 0, checkedAt: 0, buffer: null, gzip: null, etag: "", paths: new Map() };

async function referenceCatalog() {
  if (reference.buffer && Date.now() - reference.checkedAt < 60_000) return reference;
  reference.checkedAt = Date.now();
  let info;
  try { info = await stat(referenceCatalogPath); } catch { return reference; }
  if (reference.buffer && info.mtimeMs === reference.mtime) return reference;
  try {
    const rows = JSON.parse(await readFile(referenceCatalogPath, "utf8"));
    const prefix = referenceRoot.endsWith("/") ? referenceRoot : `${referenceRoot}/`;
    const paths = new Map();
    const out = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row?.id || typeof row.id !== "string") continue;
      const id = `ref-${row.id}`;
      if (row.file) {
        const full = resolve(join(referenceRoot, row.file));
        if (full.startsWith(prefix)) paths.set(id, full);   // no escaping the root
      }
      out.push({ ...row, id, library: "reference" });
    }
    const buffer = Buffer.from(JSON.stringify(out));
    reference = {
      mtime: info.mtimeMs, checkedAt: Date.now(), buffer, gzip: gzipSync(buffer, { level: 6 }),
      etag: `"ref-${createHash("sha1").update(buffer).digest("hex").slice(0, 16)}"`, paths,
    };
    console.log(`Reference Room: ${out.length} titles, ${paths.size} on disk`);
  } catch (error) { console.error("Could not read the Reference Room catalogue:", error.message); }
  return reference;
}

async function proxyBook(request, response, url) {
  const id = decodeURIComponent(url.pathname.slice("/api/book/".length));
  if (!driveIdPattern.test(id)) { response.writeHead(400).end("Invalid book identifier"); return; }
  const format = (url.searchParams.get("format") || "EPUB").toUpperCase();
  const mimeType = bookMimeTypes[format] || "application/octet-stream";

  if (id.startsWith("ref-")) {
    const file = (await referenceCatalog()).paths.get(id);
    if (file) {
      // ?download=1 saves the file (slides, spreadsheets) instead of opening it.
      if (url.searchParams.get("download")) {
        response.setHeader("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}`);
      }
      try { await sendLocalBook(request, response, file, mimeType); return; }
      catch { if (!response.headersSent) { response.removeHeader("content-disposition"); } }
    }
  }

  // A book on this Pi never goes near Drive.
  const onDisk = await localBookPath(id);
  if (onDisk) {
    try { await sendLocalBook(request, response, onDisk, mimeType); return; }
    catch { if (!response.headersSent) { response.writeHead(404).end("Book file missing"); return; } }
  }

  if (!response.headersSent) response.writeHead(404).end("This book is not available in the local library. Refresh the library or scan for new additions in Settings.");
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------
await loadLibraryState();
await loadDownloadedCovers();
await loadCatalogAndCaches();

function sendHtml(request, response, html, cacheControl = "no-store") {
  const entry = makeEntry(Buffer.from(html), "text/html; charset=utf-8", cacheControl);
  respond(request, response, entry);
}

// ---------------------------------------------------------------------------
// Public access
//
// The library has never asked who you are: it answers on the home network and
// on the tailnet, and nowhere else. For reading away from home without
// Tailscale, a second listener carries the same app to Tailscale Funnel - the
// open internet - and everything on it sits behind a passphrase.
//
// Two listeners rather than one with a "is this request public?" check:
// Funnel and tailnet traffic both arrive from tailscale serve on loopback, and
// a header is the only difference between them. A port can't be forged. The
// public one binds to 127.0.0.1, so the only way to reach it is through Funnel.
//
// The passphrase is stored as a scrypt hash, never in the source or in plain
// text on disk. It is set, once, from the private side (see /api/public-access)
// and compared the way ReelPi compares its own: capitals, stray spaces and
// Unicode look-alikes a phone keyboard adds don't decide whether it opens.
// ---------------------------------------------------------------------------
const publicPort = Number(process.env.READING_ROOM_PUBLIC_PORT ?? 4315);
const publicAccessPath = join(dataDir, "public-access.json");
const SESSION_COOKIE = "hb_session";
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;   // 90 days, as ReelPi
const OPEN_ON_PUBLIC = new Set([
  "/login", "/favicon.svg", "/home-books-icon.svg", "/apple-touch-icon.png",
  "/icon-192.png", "/icon-512.png", "/manifest.webmanifest",
]);

let publicAccess = null;   // { salt, hash, secret, updatedAt } once set
try { publicAccess = JSON.parse(readFileSync(publicAccessPath, "utf8")); } catch { /* not set up yet */ }

function normalisePassphrase(value) {
  return String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}
function hashPassphrase(passphrase, salt) {
  return scryptSync(normalisePassphrase(passphrase), salt, 32).toString("base64url");
}
function passphraseMatches(given) {
  if (!publicAccess) return false;
  const a = Buffer.from(hashPassphrase(given, publicAccess.salt));
  const b = Buffer.from(publicAccess.hash);
  return a.length === b.length && timingSafeEqual(a, b);
}
async function savePublicAccess(passphrase) {
  const next = {
    salt: randomBytes(16).toString("base64url"),
    secret: randomBytes(32).toString("base64url"),   // a new one signs everyone out
    updatedAt: new Date().toISOString(),
  };
  next.hash = hashPassphrase(passphrase, next.salt);
  await mkdir(dataDir, { recursive: true });
  const tmp = `${publicAccessPath}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
  await rename(tmp, publicAccessPath);
  publicAccess = next;
}

function signSession(exp) {
  return createHmac("sha256", publicAccess.secret).update(`session|${exp}`).digest("base64url");
}
function sessionValid(request) {
  if (!publicAccess) return false;
  const cookie = String(request.headers.cookie || "").split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  const match = /^(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(cookie ? cookie.slice(SESSION_COOKIE.length + 1) : "");
  if (!match || !(Number(match[1]) > Date.now())) return false;
  const given = Buffer.from(match[2]);
  const want = Buffer.from(signSession(Number(match[1])));
  return given.length === want.length && timingSafeEqual(given, want);
}

// Ten misses in fifteen minutes shuts the door on that caller; a hundred from
// everyone together shuts it for everyone, so a guessable phrase can't simply
// be worked through from many addresses.
const loginMisses = new Map();
let globalMisses = { count: 0, until: 0 };
function callerOf(request) {
  // Only trusted because the public listener is bound to loopback: the one
  // thing that can connect to it is tailscale serve, which sets this header.
  return String(request.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
}
function loginBlocked(who, now = Date.now()) {
  const own = loginMisses.get(who);
  return (own && own.until > now && own.count >= 10) || (globalMisses.until > now && globalMisses.count >= 100);
}
function loginMissed(who, now = Date.now()) {
  const own = loginMisses.get(who);
  if (!own || own.until <= now) loginMisses.set(who, { count: 1, until: now + 900000 });
  else own.count++;
  if (globalMisses.until <= now) globalMisses = { count: 1, until: now + 900000 };
  else globalMisses.count++;
  if (loginMisses.size > 5000) for (const [key, value] of loginMisses) if (value.until <= now) loginMisses.delete(key);
}

async function readSmallBody(request, limit = 4096) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > limit) throw Object.assign(new Error("too large"), { status: 413 });
  }
  return body;
}

// Only a same-site path, so a crafted link can't bounce you somewhere else.
function safeNext(value) {
  const next = String(value || "/");
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

function loginPage(next, message = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow"><title>Home Books</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>
:root{color-scheme:light dark;--bg:#f3efe5;--ink:#1f1d1a;--muted:#6b665c;--line:#d8d0bf;--field:#fffdf8;--btn:#203a32;--btn-ink:#f3efe5;--bad:#9b2c1f}
@media (prefers-color-scheme:dark){:root{--bg:#202123;--ink:#f1eee6;--muted:#b3ada1;--line:#45443f;--field:#2a2b2e;--btn:#d8c9aa;--btn-ink:#202123;--bad:#f0a193}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);
  font:17px/1.45 -apple-system,system-ui,sans-serif;padding:24px}
main{width:100%;max-width:340px;text-align:center}
svg{width:52px;height:52px;margin-bottom:14px}
h1{font:600 26px/1.2 "New York","Iowan Old Style",Georgia,serif;margin:0 0 8px}
p{color:var(--muted);margin:0 0 22px}
input{width:100%;font:inherit;font-size:17px;padding:13px 15px;border-radius:12px;border:1px solid var(--line);
  background:var(--field);color:var(--ink);margin-bottom:12px}
button{width:100%;font:inherit;font-weight:600;padding:13px;border:0;border-radius:999px;background:var(--btn);color:var(--btn-ink)}
.bad{color:var(--bad);margin:-2px 0 14px;font-size:15px}
</style></head><body><main>
<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 8C12.4 5.2 7.9 4.6 3.8 5.2A1.5 1.5 0 0 0 2.5 6.7v17.1a1.4 1.4 0 0 0 1.6 1.4C8.5 24.6 12.6 25.2 16 28c3.4-2.8 7.5-3.4 11.9-2.8a1.4 1.4 0 0 0 1.6-1.4V6.7a1.5 1.5 0 0 0-1.3-1.5C24.1 4.6 19.6 5.2 16 8Zm0 0v20"/></svg>
<h1>Home Books</h1>
<p>Enter the passphrase to open the library.</p>
<form method="post" action="/login">
<input type="hidden" name="next" value="${escapeHtml(next)}">
<input type="password" name="passphrase" placeholder="Passphrase" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" autofocus required>
${message ? `<div class="bad" role="alert">${escapeHtml(message)}</div>` : ""}
<button type="submit">Open</button>
</form>
</main></body></html>`;
}

function sendLogin(response, status, next, message) {
  const body = loginPage(next, message);
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
  });
  response.end(body);
}

// Runs before the normal routes on the public listener. True when it answered.
async function publicGate(request, response) {
  const url = new URL(request.url || "/", "http://public");
  if (!publicAccess) {
    response.writeHead(503, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    response.end("Home Books isn't open to the internet yet.");
    return true;
  }
  if (url.pathname === "/login" && request.method === "POST") {
    const who = callerOf(request);
    let fields;
    try { fields = new URLSearchParams(await readSmallBody(request)); }
    catch { response.writeHead(413).end(); return true; }
    const next = safeNext(fields.get("next"));
    if (loginBlocked(who)) { sendLogin(response, 429, next, "Too many attempts. Try again in fifteen minutes."); return true; }
    if (!passphraseMatches(fields.get("passphrase"))) {
      loginMissed(who);
      sendLogin(response, 401, next, "That passphrase doesn't open it.");
      return true;
    }
    loginMisses.delete(who);
    const exp = Date.now() + SESSION_TTL_MS;
    response.writeHead(303, {
      location: next,
      "cache-control": "no-store",
      // Always Secure: the only way in is Funnel, which is always https.
      "set-cookie": `${SESSION_COOKIE}=${exp}.${signSession(exp)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`,
    });
    response.end();
    return true;
  }
  if (url.pathname === "/logout") {
    response.writeHead(303, {
      location: "/login", "cache-control": "no-store",
      "set-cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    });
    response.end();
    return true;
  }
  if (url.pathname === "/login") {
    if (sessionValid(request)) { response.writeHead(303, { location: safeNext(url.searchParams.get("next")) }).end(); return true; }
    sendLogin(response, 200, safeNext(url.searchParams.get("next")));
    return true;
  }
  // Setting the passphrase belongs to the home side only, signed in or not.
  if (url.pathname === "/api/public-access") { response.writeHead(404).end(); return true; }
  if (OPEN_ON_PUBLIC.has(url.pathname) || sessionValid(request)) return false;
  // A browser page gets sent to sign in; anything else (catalogue, covers, book
  // files, the API) gets a plain refusal it can act on.
  const wantsPage = (request.method === "GET" || request.method === "HEAD")
    && String(request.headers.accept || "").includes("text/html");
  if (wantsPage) {
    response.writeHead(302, { location: `/login?next=${encodeURIComponent(url.pathname + url.search)}`, "cache-control": "no-store" });
  } else {
    response.writeHead(401, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.write(JSON.stringify({ error: "Sign in required" }));
  }
  response.end();
  return true;
}

// Private side only. Sets the passphrase the first time; after that, changing
// it needs the current one, so a guest on the home Wi-Fi can't take it over.
async function handlePublicAccess(request, response) {
  if (request.method === "GET") { sendJson(response, 200, { configured: !!publicAccess, updatedAt: publicAccess?.updatedAt || null }); return; }
  if (request.method !== "POST") { response.writeHead(405).end("GET or POST"); return; }
  let payload;
  try { payload = JSON.parse(await readSmallBody(request) || "{}"); }
  catch { sendJson(response, 400, { error: "Send JSON: {\"passphrase\": \"...\"}" }); return; }
  if (publicAccess && !passphraseMatches(payload.current)) { sendJson(response, 403, { error: "Changing it needs the current passphrase." }); return; }
  if (normalisePassphrase(payload.passphrase).length < 8) { sendJson(response, 400, { error: "Use at least eight characters." }); return; }
  await savePublicAccess(payload.passphrase);
  sendJson(response, 200, { configured: true, updatedAt: publicAccess.updatedAt });
}

const handler = async (request, response) => {
  try {
    const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      const problem = mutationProblem(request);
      if (problem) { sendJson(response, problem.status, { error: problem.error }); return; }
    }
    switch (url.pathname) {
      case "/settings.html": {
        // Older bookmarks targeted the retired standalone Settings document.
        // Settings now lives inside the React library; do not expose a stale
        // copy left on disk by an earlier additive deployment.
        response.writeHead(302, { location: "/", "cache-control": "no-store" });
        response.end();
        return;
      }
      case "/catalog.json": {
        if (request.headers["if-none-match"] === catalogEtag) {
          response.writeHead(304, { etag: catalogEtag, "cache-control": "no-cache, must-revalidate" });
          response.end();
          return;
        }
        respond(request, response, {
          buffer: catalogBuffer, gzip: catalogGzip, etag: catalogEtag,
          type: "application/json; charset=utf-8", cacheControl: "no-cache, must-revalidate",
        });
        return;
      }
      case "/reference-catalog.json": {
        const ref = await referenceCatalog();
        if (!ref.buffer) { response.writeHead(503, { "cache-control": "no-store" }).end("[]"); return; }
        if (request.headers["if-none-match"] === ref.etag) {
          response.writeHead(304, { etag: ref.etag, "cache-control": "no-cache, must-revalidate" });
          response.end();
          return;
        }
        respond(request, response, {
          buffer: ref.buffer, gzip: ref.gzip, etag: ref.etag,
          type: "application/json; charset=utf-8", cacheControl: "no-cache, must-revalidate",
        });
        return;
      }
      case "/api/tts": case "/api/tts/voices":
        if (await ttsRoute(request, response, url)) return;
        break;
      case "/api/settings/state": case "/api/settings/sources":
      case "/api/settings/scan": case "/api/settings/gaps":
      case "/api/settings/ebook-search": case "/api/settings/ebook-import": case "/api/settings/ebook-upload":
        if (await settingsRoute(request, response, url, (id) => catalog.some(book => book.id === id))) return;
        break;
      case "/api/library-state": await handleLibraryState(request, response); return;
      case "/api/public-access": await handlePublicAccess(request, response); return;
      case "/api/cover": await cover(response, url); return;
      case "/api/cover/download": await downloadCover(request, response); return;
      case "/api/meta-fix":
        if (request.method !== "POST") { response.writeHead(405).end("POST only"); return; }
        await metaFix(request, response); return;
      case "/api/quarantine":
        if (request.method !== "POST") { response.writeHead(405).end("POST only"); return; }
        await quarantine(request, response); return;
      case "/api/health": {
        sendJson(response, 200, {
          ok: true,
          version: APP_VERSION,
          pid: process.pid,
          uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
          books: catalog.length,
          readingStates: libraryState.size,
          coversCached: coverCache.size,
          warmer: { ...warmerProgress },
          urls: {
            local: `http://127.0.0.1:${port}`,
            lan: lanAddress() ? `http://${lanAddress()}:${port}` : null,
            secure: certPath && lanAddress() ? `https://${lanAddress()}:${httpsPort}` : null,
          },
        });
        return;
      }
      case "/qr.svg": {
        const text = (url.searchParams.get("text") || "").slice(0, 200);
        if (!text) { response.writeHead(400).end("Missing text"); return; }
        try {
          const entry = makeEntry(Buffer.from(qrSvg(text, {
            size: Math.min(1024, Math.max(80, Number(url.searchParams.get("size")) || 260)),
          })), "image/svg+xml", "public, max-age=3600");
          respond(request, response, entry);
        } catch { response.writeHead(400).end("Text too long"); }
        return;
      }
      case "/stats": case "/stats/": sendHtml(request, response, statsPage()); return;
      case "/connect": case "/connect/": sendHtml(request, response, connectPage(request)); return;
      default:
        if (url.pathname.startsWith("/api/book/")) { await proxyBook(request, response, url); return; }
        await serveFile(request, response, url.pathname);
    }
  } catch (error) {
    console.error(error);
    if (!response.headersSent) response.writeHead(500).end("The Reading Room encountered an error");
  }
};

const servers = [];

const http = createHttpServer(handler);
http.keepAliveTimeout = 65000;
http.headersTimeout = 70000;
http.requestTimeout = 0;                 // large book downloads must not time out
servers.push(http);
http.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${port} is already in use — another copy of The Reading Room may be running.`);
    process.exit(2);
  }
  console.error("Server error:", error.message);
  process.exit(1);
});
http.listen(port, host, () => {
  const ip = lanAddress();
  console.log(`The Reading Room is running at http://127.0.0.1:${port}`);
  if (ip) console.log(`On this network: http://${ip}:${port}  (pairing page: /connect)`);
  console.log(`Reading state syncs via ${statePath}`);
  setTimeout(() => { runWarmer().catch((e) => console.error("Warmer error:", e.message)); }, 2500);
});

// The Funnel side. Loopback only: tailscale serve is the one thing that can reach it.
if (publicPort > 0) {
  const outside = createHttpServer(async (request, response) => {
    try {
      if (await publicGate(request, response)) return;
    } catch (error) {
      console.error(error);
      if (!response.headersSent) response.writeHead(500).end("Home Books encountered an error");
      return;
    }
    await handler(request, response);
  });
  outside.keepAliveTimeout = 65000;
  outside.headersTimeout = 70000;
  outside.requestTimeout = 0;
  servers.push(outside);
  outside.on("error", (error) => console.error("Public endpoint unavailable:", error.message));
  outside.listen(publicPort, "127.0.0.1", () => {
    console.log();
  });
}

if (certPath && keyPath) {
  try {
    const secure = createHttpsServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, handler);
    secure.keepAliveTimeout = 65000;
    secure.headersTimeout = 70000;
    secure.requestTimeout = 0;
    servers.push(secure);
    secure.on("error", (error) => console.error("HTTPS endpoint unavailable:", error.message));
    secure.listen(httpsPort, host, () => {
      console.log(`Secure endpoint at https://${lanAddress() || host}:${httpsPort}`);
    });
  } catch (error) {
    console.error("HTTPS disabled (could not load certificate):", error.message);
  }
}

// Flush caches on the way out so a restart never loses warmed covers.
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Shutting down (${signal})…`);
  for (const server of servers) server.close();
  try { await Promise.race([Promise.all([flushCoverCache(), writeChain]), new Promise((r) => setTimeout(r, 2000))]); }
  finally { process.exit(0); }
}
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => shutdown(signal));
