// Reading Room — settings API.
//
// Kept out of standalone-server.mjs so the server gains one import and one
// route line rather than another few hundred lines to hand-merge later.
//
// The web app runs hardened (NoNewPrivileges, ProtectSystem=strict, writable
// only under /var/lib/reading-room), so it cannot scan Drive or install a
// catalogue itself. It writes a request file instead; a systemd path unit
// notices and runs the privileged rebuild. Everything here is therefore
// read-only except for settings.json and that request file.
import { access, readFile, writeFile, readdir, realpath, stat, chmod } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const DATA = process.env.READING_ROOM_DATA || "/var/lib/reading-room";
const SITE = process.env.READING_ROOM_SITE || "/opt/reading-room/current/site";
const COVER_DIR = process.env.READING_ROOM_COVER_ART || "/mnt/seagate/ReadingRoom/covers";

const SETTINGS = join(DATA, "settings.json");
const STATUS = join(DATA, "scan-status.json");
const REQUEST = join(DATA, "scan-request.json");

const DEFAULT_DROP = "Books/Archive/New Imports";
const LIBGEN_DROP = process.env.READING_ROOM_LIBGEN_DROP;
const LIBGEN_WORKER = fileURLToPath(new URL("./libgen-epub.py", import.meta.url));
const execFileAsync = promisify(execFile);
let searches = 0;
let importing = false;

const DEFAULT_SOURCES = [
  { id: "books", name: "Books", path: "Books", enabled: true },
  { id: "scripts", name: "Scripts", path: "Scripts", enabled: true },
];

const json = (response, code, body) => {
  const payload = JSON.stringify(body);
  response.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  }).end(payload);
};

const readJson = async (path, fallback) => {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return fallback; }
};

async function loadSettings() {
  const s = await readJson(SETTINGS, null);
  if (!s || !Array.isArray(s.sources) || !s.sources.length) {
    return { sources: DEFAULT_SOURCES, dropFolder: (s && s.dropFolder) || DEFAULT_DROP };
  }
  if (!s.dropFolder) s.dropFolder = DEFAULT_DROP;
  return s;
}

// The service runs UMask=0077, so this would land 0600 and the rebuild (a
// different user) could not read which sources were configured - it would
// silently fall back to the defaults and skip every local folder.
const saveSettings = async (s) => {
  await writeFile(SETTINGS, JSON.stringify(s, null, 2));
  await chmod(SETTINGS, 0o644);
};

// A title the scanner derived from a filename rather than real metadata:
// "0f 8 - Gotham Knights #056", "031228716XImmediate Fiction B", "31".
const FILENAMEISH = /\d{3,}|_|^\W|\.(pdf|epub|mobi)$|retail|calibre|z-?lib|www\./i;

async function libgenFolder(settings) {
  if (!LIBGEN_DROP) return null;
  const parts = settings.dropFolder.split("/");
  const source = settings.sources.find(item => item.kind === "local" && item.enabled !== false && item.name === parts[0]);
  if (!source || !parts.slice(1).length || parts.some(part => !part || part === "." || part === "..")) return null;
  try {
    const root = await realpath(source.path);
    const folder = await realpath(resolve(root, ...parts.slice(1)));
    return folder.startsWith(root + sep) && folder === LIBGEN_DROP && (await stat(folder)).isDirectory() ? folder : null;
  } catch { return null; }
}

async function runLibgen(...args) {
  const { stdout } = await execFileAsync("/usr/bin/python3", [LIBGEN_WORKER, ...args], {
    timeout: 60_000, maxBuffer: 160_000,
  });
  const result = JSON.parse(stdout);
  if (result.error) throw new Error(result.error);
  return result;
}

async function queueImportScan() {
  try {
    await writeFile(REQUEST, JSON.stringify({ mode: "incremental", requestedAt: new Date().toISOString() }), { flag: "wx", mode: 0o644 });
    await chmod(REQUEST, 0o644);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    // The scanner already has a pending request. The EPUB is in place before
    // this check, so that request can pick it up.
  }
}

async function libgenRoute(request, response, url, isIndexed) {
  const folder = await libgenFolder(await loadSettings());
  if (!folder) return json(response, 503, { error: "EPUB downloads are unavailable for the current drop folder." });

  if (url.pathname === "/api/settings/ebook-search") {
    if (request.method !== "GET") return json(response, 405, { error: "Use GET to search." });
    const query = (url.searchParams.get("q") || "").trim();
    const page = Number(url.searchParams.get("page") || 1);
    if (query.length < 3 || query.length > 120 || !Number.isInteger(page) || page < 1 || page > 20) {
      return json(response, 400, { error: "Enter a title or author from 3 to 120 characters." });
    }
    if (searches >= 3) return json(response, 429, { error: "LibGen is busy. Try again in a moment." });
    searches++;
    try {
      return json(response, 200, await runLibgen("search", query, String(page)));
    } catch (error) {
      return json(response, 502, { error: error.killed ? "LibGen took too long to reply." : "LibGen search could not finish. Please try again." });
    } finally { searches--; }
  }

  if (request.method === "GET") {
    const id = url.searchParams.get("id") || "";
    if (!/^L[0-9a-f]{40}$/.test(id)) return json(response, 400, { error: "Invalid import ID." });
    const pending = await access(REQUEST).then(() => true, () => false);
    const status = await readJson(STATUS, { state: "idle" });
    return json(response, 200, { indexed: isIndexed(id), status: pending ? "requested" : status.state });
  }
  if (request.method !== "POST") return json(response, 405, { error: "Use POST to import an EPUB." });

  let body = "";
  let hash;
  try {
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 4096) return json(response, 413, { error: "Import request too large." });
    }
    ({ id: hash } = JSON.parse(body));
  } catch {
    return json(response, 400, { error: "Invalid import request." });
  }
  if (typeof hash !== "string" || !/^[0-9a-f]{32}$/.test(hash)) {
    return json(response, 400, { error: "Select an EPUB result." });
  }
  if (importing) return json(response, 409, { error: "An EPUB download is already running." });
  importing = true;
  try {
    const { file, existing } = await runLibgen("download", hash, folder);
    const id = "L" + createHash("sha1").update(join(folder, file)).digest("hex");
    if (!isIndexed(id)) {
      try { await queueImportScan(); }
      catch { return json(response, 503, { error: "The EPUB was saved. Retry to queue the library scan." }); }
    }
    return json(response, 202, { id, existing, indexed: isIndexed(id) });
  } catch (error) {
    return json(response, 502, { error: error.killed ? "The EPUB download timed out." : "The selected EPUB could not be downloaded and verified. Try another edition." });
  } finally { importing = false; }
}

async function coverIds() {
  try {
    const names = await readdir(COVER_DIR);
    return new Set(names.filter((n) => n.endsWith(".jpg")).map((n) => n.slice(0, -4)));
  } catch { return new Set(); }
}

async function catalogue() {
  return readJson(join(SITE, "catalog.json"), []);
}

async function gapSummary() {
  const [books, covers] = await Promise.all([catalogue(), coverIds()]);
  let noCover = 0, noAuthor = 0, poorTitle = 0;
  for (const b of books) {
    if (!covers.has(b.id)) noCover++;
    if (!(b.author || "").trim()) noAuthor++;
    if (FILENAMEISH.test(b.title || "")) poorTitle++;
  }
  return { total: books.length, noCover, noAuthor, poorTitle, withCover: books.length - noCover };
}

async function gapList(kind, limit = 300) {
  const [books, covers] = await Promise.all([catalogue(), coverIds()]);
  const test = kind === "cover" ? (b) => !covers.has(b.id)
    : kind === "author" ? (b) => !(b.author || "").trim()
    : (b) => FILENAMEISH.test(b.title || "");
  const hits = books.filter(test);
  return {
    kind,
    count: hits.length,
    items: hits.slice(0, limit).map((b) => ({
      id: b.id, title: b.title, author: b.author || "", format: b.format,
      path: b.path, url: b.url, hasCover: covers.has(b.id),
    })),
  };
}

export async function settingsRoute(request, response, url, isIndexed = () => false) {
  const path = url.pathname;
  if (path === "/api/settings/ebook-search" || path === "/api/settings/ebook-import") {
    await libgenRoute(request, response, url, isIndexed);
    return true;
  }

  if (path === "/api/settings/state" && request.method === "GET") {
    const [settings, status, gaps, books] = await Promise.all([
      loadSettings(), readJson(STATUS, { state: "idle" }), gapSummary(), catalogue(),
    ]);
    let catalogueModified = null;
    try { catalogueModified = (await stat(join(SITE, "catalog.json"))).mtime.toISOString(); } catch {}
    const formats = {};
    for (const b of books) formats[b.format] = (formats[b.format] || 0) + 1;
    json(response, 200, { sources: settings.sources, dropFolder: settings.dropFolder,
                          status, gaps, formats, catalogueModified, libgen: Boolean(await libgenFolder(settings)) });
    return true;
  }

  if (path === "/api/settings/sources" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 65536) { json(response, 413, { error: "too large" }); return true; }
    }
    let payload;
    try { payload = JSON.parse(body || "{}"); } catch { json(response, 400, { error: "bad JSON" }); return true; }

    const settings = await loadSettings();
    const clean = (v) => String(v || "").replace(/^\/+|\/+$/g, "").trim();

    if (payload.action === "add") {
      const p = clean(payload.path);
      // Anything outside Books/ or Scripts/ would be silently dropped by
      // drive-scan.mjs, so refuse it here rather than appear to accept it.
      // Two kinds of source now: a path inside Drive, or an absolute path on
      // this Pi (anything starting with "/").
      const isLocal = String(payload.path || "").trim().startsWith("/");
      if (!isLocal && (!p || !/^(Books|Scripts)(\/|$)/.test(p))) {
        json(response, 400, {
          error: "Use Books/ or Scripts/, or a full folder path on the Pi starting with /.",
        });
        return true;
      }
      if (settings.sources.some((s) => s.path === p)) {
        json(response, 409, { error: "That folder is already a source." });
        return true;
      }
      const localPath = String(payload.path || "").trim().replace(/\/+$/, "");
      settings.sources.push({
        id: "s" + Date.now().toString(36),
        name: clean(payload.name) || (isLocal ? localPath : p).split("/").pop(),
        path: isLocal ? localPath : p,
        kind: isLocal ? "local" : "drive",
        enabled: true,
      });
    } else if (payload.action === "remove") {
      settings.sources = settings.sources.filter((s) => s.id !== payload.id);
      if (!settings.sources.length) {
        json(response, 400, { error: "Keep at least one source folder." });
        return true;
      }
    } else if (payload.action === "toggle") {
      const s = settings.sources.find((x) => x.id === payload.id);
      if (s) s.enabled = !s.enabled;
    } else if (payload.action === "dropFolder") {
      const p = clean(payload.path);
      if (!p || !/^(Books|Scripts)(\/|$)/.test(p)) {
        json(response, 400, { error: "Drop folder must be inside Books/ or Scripts/." });
        return true;
      }
      settings.dropFolder = p;
    } else {
      json(response, 400, { error: "unknown action" });
      return true;
    }
    await saveSettings(settings);
    json(response, 200, { sources: settings.sources, dropFolder: settings.dropFolder });
    return true;
  }

  if (path === "/api/settings/scan" && request.method === "POST") {
    const status = await readJson(STATUS, { state: "idle" });
    if (status.state === "running") {
      json(response, 409, { error: "A scan is already running.", status });
      return true;
    }
    let mode = "full";
    try {
      let body = "";
      for await (const chunk of request) { body += chunk; if (body.length > 4096) break; }
      if (JSON.parse(body || "{}").mode === "incremental") mode = "incremental";
    } catch { /* no body: a full scan */ }
    // The privileged rebuild is started by a systemd path unit watching this.
    // "incremental" lists only the drop folder and appends; "full" relists all
    // of Drive and rebuilds, so deleted books drop out.
    await writeFile(REQUEST, JSON.stringify({ requestedAt: new Date().toISOString(), mode }));
    // UMask=0077 would leave this 0600 and unreadable by the rebuild,
    // which runs as a different user and would silently fall back to a
    // full scan.
    await chmod(REQUEST, 0o644);
    json(response, 202, { state: "requested", mode });
    return true;
  }

  if (path === "/api/settings/gaps" && request.method === "GET") {
    const kind = url.searchParams.get("kind") || "cover";
    if (!["cover", "author", "title"].includes(kind)) {
      json(response, 400, { error: "unknown kind" });
      return true;
    }
    json(response, 200, await gapList(kind));
    return true;
  }

  return false;
}
