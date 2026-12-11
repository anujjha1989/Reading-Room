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
import { access, readFile, writeFile, readdir, realpath, stat, chmod, open, unlink, link } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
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
let importing = null;
const importResults = new Map();
const uploads = new Map();
let publishUploads = Promise.resolve();
const uploadChunkBytes = 2 * 1024 * 1024;
const uploadMaxBytes = 100 * 1024 * 1024;
const hour = 60 * 60 * 1000;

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
    if (/^[0-9a-f]{32}$/.test(id)) {
      if (importing === id) return json(response, 200, { downloading: true });
      const result = importResults.get(id);
      if (result?.error) return json(response, 502, result);
      if (result) return json(response, 200, { ...result, indexed: isIndexed(result.id) });
      // Catalogue installation may restart the server between status checks.
      const file = (await readdir(folder, { withFileTypes: true }))
        .find(entry => entry.isFile() && entry.name.endsWith(` [libgen-${id}].epub`));
      if (file) {
        const libraryId = "L" + createHash("sha1").update(join(folder, file.name)).digest("hex");
        return json(response, 200, { id: libraryId, indexed: isIndexed(libraryId) });
      }
      return json(response, 404, { error: "Download status is unavailable. You can retry this edition." });
    }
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
  if (importing === hash) return json(response, 202, { downloading: true });
  if (importing) return json(response, 409, { error: "An EPUB download is already running." });
  importing = hash;
  importResults.delete(hash);
  void finishEpubImport(hash, folder, isIndexed);
  return json(response, 202, { downloading: true });
}

async function finishEpubImport(hash, folder, isIndexed) {
  let result;
  try {
    const { file } = await runLibgen("download", hash, folder);
    const id = "L" + createHash("sha1").update(join(folder, file)).digest("hex");
    const queued = isIndexed(id) || await queueImportScan().then(() => true, () => false);
    result = { id, queued };
  } catch (error) {
    result = { error: error.killed ? "The EPUB download timed out." : "The selected EPUB could not be downloaded and verified. Try another edition." };
  } finally {
    importResults.set(hash, result);
    setTimeout(() => {
      if (importResults.get(hash) === result) importResults.delete(hash);
    }, 5 * 60_000).unref();
    importing = null;
  }
}

// Chunks stay below the iOS in-app browser proxy's request-body limit.
async function readUploadBody(request, limit) {
  if (Number(request.headers["content-length"]) > limit) return null;
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function newUpload(request, response, folder) {
  let payload;
  try { payload = JSON.parse(await readUploadBody(request, 2048)); } catch { /* invalid input */ }
  const { name, size } = payload || {};
  const match = typeof name === "string" && /^([^/\\]+)\.(epub|pdf)$/i.exec(name);
  if (!match || !Number.isSafeInteger(size) || size <= 0 || size > uploadMaxBytes) {
    return json(response, 400, { error: "Choose an EPUB or PDF up to 100 MB." });
  }

  // Remove abandoned partial files after a disconnect or service restart.
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (!entry.isFile() || !/^\.rr-upload-[0-9a-f-]{36}\.partial$/.test(entry.name)) continue;
    const id = entry.name.slice(11, -8);
    const job = uploads.get(id);
    if (job?.busy) continue;
    const path = join(folder, entry.name);
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > hour) {
      await unlink(path).catch(() => {});
      uploads.delete(id);
    }
  }
  if (uploads.size >= 6) return json(response, 429, { error: "Uploads are busy. Try again shortly." });
  const safeStem = Array.from(match[1].normalize("NFC").replace(/[\x00-\x1f<>:"|?*]/g, " ").trim().replace(/^\.+|[. ]+$/g, "")).slice(0, 48).join("") || "Book";
  // The scanner skips folder sidecars by name. An explicitly selected book
  // can have a title such as "About a Boy"; preserve it as a book.
  const sidecar = /^(?:read[ _-]?me|chronology|license|metadata|notes?|about|cover|contents?|index)(?:\b|[._-])/i;
  const stem = sidecar.test(safeStem) ? `_${safeStem}` : safeStem;
  const extension = match[2].toLowerCase();
  const id = randomUUID();
  const path = join(folder, `.rr-upload-${id}.partial`);
  await writeFile(path, "", { flag: "wx", mode: 0o600 });
  uploads.set(id, { path, folder, stem, extension, size, offset: 0, hash: createHash("sha256"), busy: false });
  return json(response, 201, { uploadId: id, chunkBytes: uploadChunkBytes });
}

async function validateUpload(job) {
  if (job.extension === "epub") return runLibgen("validate", job.path).then(result => result.title);
  // Poppler is already installed on the Pi for the catalogue's PDF metadata.
  const { stdout } = await execFileAsync("pdfinfo", [job.path], { timeout: 12_000, maxBuffer: 32_000 });
  if (!/^Pages:\s*[1-9]\d*/m.test(stdout)) throw new Error("This PDF has no pages.");
  return /^Title:[ \t]*(.*)$/m.exec(stdout)?.[1].trim().slice(0, 250) || job.stem;
}

async function publishUpload(job, digest) {
  const receipt = join(job.folder, `.rr-upload-${digest}.json`);
  const previous = await readJson(receipt, null);
  if (typeof previous?.file === "string" && !/[/\\]/.test(previous.file)) {
    const path = join(job.folder, previous.file);
    if ((await stat(path).catch(() => null))?.isFile()) return path;
  }
  const primary = join(job.folder, `${job.stem}.${job.extension}`);
  const alternate = join(job.folder, `${job.stem} [${digest.slice(0, 16)}].${job.extension}`);
  let path = primary;
  try { await link(job.path, path); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    path = alternate;
    await link(job.path, path);
  }
  await writeFile(receipt, JSON.stringify({ file: path.slice(job.folder.length + 1) })).catch(() => {});
  return path;
}

async function uploadRoute(request, response, url, isIndexed) {
  const folder = await libgenFolder(await loadSettings());
  if (!folder) return json(response, 503, { error: "New Imports is unavailable." });
  if (request.method === "POST") return newUpload(request, response, folder);
  if (request.method !== "PUT") return json(response, 405, { error: "Use POST to start an upload." });
  const key = url.searchParams.get("id");
  const job = uploads.get(key);
  if (!job || job.folder !== folder) return json(response, 404, { error: "This upload expired. Choose the file again." });
  const offset = url.searchParams.get("offset");
  if (job.busy || offset !== String(job.offset)) return json(response, 409, { error: "The upload is out of order. Choose the file again." });

  job.busy = true;
  let finished = false;
  try {
    const chunk = await readUploadBody(request, Math.min(uploadChunkBytes, job.size - job.offset));
    if (!chunk?.length) return json(response, 400, { error: "The file upload is incomplete or too large." });
    const file = await open(job.path, "r+");
    try {
      let written = 0;
      while (written < chunk.length) {
        const { bytesWritten } = await file.write(chunk, written, chunk.length - written, job.offset + written);
        if (!bytesWritten) throw new Error("File write did not advance.");
        written += bytesWritten;
      }
      if (job.offset + written === job.size) await file.sync();
    } finally { await file.close(); }
    job.hash.update(chunk);
    job.offset += chunk.length;
    if (job.offset < job.size) return json(response, 202, { received: job.offset });

    finished = true;
    let title;
    try { title = await validateUpload(job); }
    catch (error) { return json(response, 422, { error: error.killed ? "File validation timed out." : "This file is not a readable EPUB or PDF." }); }
    // Match the scanner's read permissions before publishing it atomically.
    await chmod(job.path, 0o644);
    const publication = publishUploads.then(() => publishUpload(job, job.hash.digest("hex")));
    publishUploads = publication.then(() => undefined, () => undefined);
    const path = await publication;
    const id = "L" + createHash("sha1").update(path).digest("hex");
    const indexed = isIndexed(id);
    let queued = true;
    if (!indexed) queued = await queueImportScan().then(() => true, () => false);
    return json(response, 202, { id, title, indexed, queued });
  } catch (error) {
    finished = true;
    console.error("Book upload:", error.message);
    return json(response, 500, { error: "Could not save the file to New Imports. Try again." });
  } finally {
    job.busy = false;
    if (finished) {
      uploads.delete(key);
      await unlink(job.path).catch(() => {});
    }
  }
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
  if (path === "/api/settings/ebook-upload") {
    await uploadRoute(request, response, url, isIndexed);
    return true;
  }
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
