import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [catalogPath, manifestPath, nextPath, summaryPath] = process.argv.slice(2);
if (![catalogPath, manifestPath, nextPath, summaryPath].every(Boolean)) {
  throw new Error("usage: drive-scan.mjs CATALOG MANIFEST NEXT SUMMARY");
}

const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
if (!Array.isArray(catalog) || !Array.isArray(manifest)) throw new Error("invalid JSON input");

const supported = new Set(["EPUB", "PDF", "MOBI", "AZW", "AZW3", "CBR", "CBZ", "DOC", "DOCX", "RTF", "TXT", "FDX"]);
const documentation = /^(?:read[ _-]?me|chronology|license|metadata|notes?|about|cover|contents?|index)(?:\b|[._-])/i;
const existingIds = new Set(catalog.map((entry) => entry.id));
// Local EPUBs have authoritative metadata; filenames are only the fallback.
let localFiles = {};
for (const mapPath of [process.env.READING_ROOM_LOCAL_MAP, path.join(path.dirname(manifestPath), "local-files.json"), "/mnt/seagate/ReadingRoom/local-files.json"].filter(Boolean)) {
  try { localFiles = JSON.parse(fs.readFileSync(mapPath, "utf8")); break; } catch {}
}
const epubPaths = Object.fromEntries(manifest.filter(file => file && !existingIds.has(file.ID) && /\.epub$/i.test(file.Path || "") && localFiles[file.ID]).map(file => [file.ID, localFiles[file.ID]]));
// Only the explicit incremental-sync path opts into source repair. Full rebuilds
// may start from an empty catalogue and must not rewrite the existing library.
let formatting = {};
if (process.env.READING_ROOM_IMPORT_REFLOW === "1" && Object.keys(epubPaths).length) {
  const helper = fileURLToPath(new URL("./epub-layout-check.py", import.meta.url));
  const backups = process.env.READING_ROOM_REFLOW_BACKUPS || path.join(path.dirname(summaryPath), "import-originals");
  const result = spawnSync("python3", [helper, backups], { input: JSON.stringify(epubPaths), encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  try {
    if (result.status !== 0) throw new Error("helper unavailable");
    formatting = JSON.parse(result.stdout);
    if (!formatting || typeof formatting !== "object" || Array.isArray(formatting)) throw new Error("invalid check result");
  } catch {
    formatting = Object.fromEntries(Object.keys(epubPaths).map(id => [id, { status: "review", reason: "Formatting check could not finish; original retained or recoverable backup available" }]));
  }
}
let embeddedMetadata = {};
if (Object.keys(epubPaths).length) {
  const helper = fileURLToPath(new URL("./epub-import-metadata.py", import.meta.url));
  const result = spawnSync("python3", [helper], { input: JSON.stringify(epubPaths), encoding: "utf8", timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  if (result.status === 0) {
    const parsed = JSON.parse(result.stdout); embeddedMetadata = parsed.metadata;
    console.log(`Embedded EPUB metadata: ${Object.keys(embeddedMetadata).length} read; ${Object.keys(parsed.errors).length} unavailable (filename fallback)`);
  } else console.warn("Embedded EPUB metadata unavailable; retaining filename fallback");
}

const normalize = (value = "") => value.normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, " ")
  .trim();

const tidy = (value = "") => value
  .replace(/&amp;?/gi, "&")
  .replace(/&#0*39;|&_?039;/gi, "'")
  .replace(/[_]+/g, " ")
  .replace(/\s+/g, " ")
  .trim();

const looksLikePerson = (value = "") => {
  const cleaned = tidy(value).replace(/[.,]/g, " ");
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 7 || /\d/.test(cleaned)) return false;
  if (/\b(book|series|collection|novel|stories|edition|volume|complete|press|publisher)\b/i.test(cleaned)) return false;
  return words.filter((word) => /^[A-Z][A-Za-z'’.-]*$/.test(word) || /^(?:and|&)$/.test(word)).length >= Math.ceil(words.length * 0.6);
};

const canonicalPerson = (value) => {
  const cleaned = tidy(value);
  const comma = cleaned.match(/^([^,]+),\s*(.+)$/);
  return comma ? `${comma[2]} ${comma[1]}`.trim() : cleaned;
};

function metadataFor(filePath) {
  const extension = path.extname(filePath).slice(1).toUpperCase();
  const directories = path.dirname(filePath).split("/").filter(Boolean);
  let stem = tidy(path.basename(filePath, path.extname(filePath)))
    .replace(/\s+-\s+libgen(?:\.li)?(?:\s+\d+)?$/i, "")
    .replace(/\s*\((?:retail|ebook|converted|fixed|v?\d+(?:\.\d+)?)\)\s*$/i, "")
    .trim();
  let title = stem;
  let author = "";
  let series = "";
  let seriesPosition = "";

  const leadingSeries = title.match(/^\[([^\]]+)\]\s*(.+)$/);
  if (leadingSeries) {
    const label = tidy(leadingSeries[1]);
    const position = label.match(/(?:book|vol(?:ume)?)?\s*#?(\d+(?:\.\d+)?)\s*$/i);
    seriesPosition = position?.[1] || "";
    series = tidy(label.replace(/(?:book|vol(?:ume)?)?\s*#?\d+(?:\.\d+)?\s*$/i, ""));
    title = leadingSeries[2];
  }

  const parts = title.split(/\s+[-–—]\s+/).map(tidy).filter(Boolean);
  if (parts.length >= 2 && /^\d+(?:\.\d+)?$/.test(parts[0])) {
    seriesPosition ||= parts.shift();
  }
  if (parts.length >= 2 && looksLikePerson(parts[0])) {
    author = canonicalPerson(parts.shift());
    title = parts.join(" — ");
  } else if (parts.length >= 2) {
    const last = parts.at(-1).replace(/\s*\(\d{4}\)\s*$/, "");
    if (looksLikePerson(last)) {
      author = canonicalPerson(last);
      parts.pop();
    }
    title = parts.join(" — ");
  }

  const inlineSeries = title.match(/^\[([^\]]+)\]\s*[-–—]?\s*(.+)$/);
  if (inlineSeries) {
    const label = tidy(inlineSeries[1]);
    const position = label.match(/(\d+(?:\.\d+)?)\s*$/);
    seriesPosition ||= position?.[1] || "";
    series ||= tidy(label.replace(/\d+(?:\.\d+)?\s*$/, ""));
    title = inlineSeries[2];
  }

  title = tidy(title)
    .replace(/^\d+(?:\.\d+)?\s*[-–—:]\s*/, "")
    .replace(/\s*\(\d{4}(?:,[^)]*)?\)\s*$/, "")
    .replace(/\s*\((?:epub|pdf|mobi)\)\s*$/i, "")
    .trim() || stem;

  const source = directories[0] === "Scripts" ? "Scripts" : "Books";
  const lowerPath = filePath.toLowerCase();
  const category = source === "Scripts" ? "Script"
    : /graphic novels?|comics?/.test(lowerPath) ? "Graphic Novel"
      : /non[ -]?fiction|biograph|history|true crime|technical/.test(lowerPath) ? "Non-Fiction"
        : /poetry|poems?/.test(lowerPath) ? "Poetry"
          : /fiction|novels?|short stories|fantasy|classics/.test(lowerPath) ? "Fiction"
            : "General";

  const genericFolders = /^(?:Books|Scripts|Fiction|Non-Fiction|General|Collections|New Books)$/i;
  const collections = directories.slice(1).filter((folder) => !genericFolders.test(folder));
  if (!series) {
    const parent = directories.at(-1) || "";
    if (/\b(series|trilogy|chronicles|saga|cycle)\b/i.test(parent)) {
      series = tidy(parent.replace(/\([^)]*\)|\b(?:complete|ebook|epub|pdf|series|collection)\b/gi, ""));
    }
  }

  const incomplete = !author;
  const workKey = incomplete
    ? `${normalize(title)}||${path.basename(filePath)} `
    : `${normalize(title)}|${normalize(author)}`;
  return { title, author, series, seriesPosition, incomplete, workKey, extension, source, collections, category };
}

const additions = [];
for (const file of manifest) {
  if (!file || file.IsDir || typeof file.Path !== "string" || typeof file.ID !== "string") continue;
  if (!/^(?:Books|Scripts)\//.test(file.Path) || existingIds.has(file.ID)) continue;
  const extension = path.extname(file.Path).slice(1).toUpperCase();
  if (!supported.has(extension) || documentation.test(path.basename(file.Path))) continue;
  const meta = metadataFor(file.Path);
  const embedded = embeddedMetadata[file.ID];
  if (embedded) {
    meta.title = embedded.title || meta.title;
    meta.author = embedded.author || meta.author;
    meta.incomplete = !meta.author;
    meta.workKey = meta.author ? `${normalize(meta.title)}|${normalize(meta.author)}` : meta.workKey;
  }
  additions.push({
    id: file.ID,
    title: meta.title,
    author: meta.author,
    series: meta.series,
    ...(meta.seriesPosition ? { seriesPosition: meta.seriesPosition } : {}),
    incomplete: meta.incomplete,
    workKey: meta.workKey,
    format: meta.extension,
    source: meta.source,
    collections: meta.collections,
    category: meta.category,
    path: path.dirname(file.Path).split("/").join(" / "),
    url: localFiles[file.ID] ? `/api/book/${file.ID}` : `https://drive.google.com/file/d/${file.ID}/view?usp=drivesdk`,
    modified: formatting[file.ID]?.status === "repaired" ? fs.statSync(localFiles[file.ID]).mtime.toISOString() : file.ModTime || new Date().toISOString(),
  });
  existingIds.add(file.ID);
}

const updated = [...catalog, ...additions];
if (new Set(updated.map((entry) => entry.id)).size !== updated.length) throw new Error("duplicate file IDs");
if (additions.length) fs.writeFileSync(nextPath, `${JSON.stringify(updated)}\n`);
const formattingResults = Object.entries(formatting).map(([id, result]) => ({ id, title: additions.find(b => b.id === id)?.title || id, ...result }));
const repaired = formattingResults.filter(r => r.status === "repaired").length;
const review = formattingResults.filter(r => r.status === "review");
const formattingMessage = formattingResults.length ? `Formatting checked: ${formattingResults.length}; repaired: ${repaired}; needs review: ${review.length}.${review.length ? " Review: " + review.slice(0, 3).map(r => `${r.title} (${r.reason})`).join("; ") + (review.length > 3 ? "; more in scan report." : ".") : ""}` : "";
if (formattingResults.length) {
  // Retain reports when a later no-op sync replaces the current summary.
  const reports = path.join(process.env.READING_ROOM_REFLOW_BACKUPS || path.join(path.dirname(summaryPath), "import-originals"), "reports");
  fs.mkdirSync(reports, { recursive: true });
  fs.writeFileSync(path.join(reports, new Date().toISOString().replace(/[:.]/g, "-") + ".json"), JSON.stringify({ at: new Date().toISOString(), results: formattingResults }, null, 2) + "\n", { flag: "wx" });
}
fs.writeFileSync(summaryPath, `${JSON.stringify({ before: catalog.length, added: additions.length, after: updated.length, titles: additions.map((entry) => entry.title), formatting: { checked: formattingResults.length, repaired, review: review.length, message: formattingMessage, results: formattingResults } }, null, 2)}\n`);
console.log(`Reading Room scan: ${additions.length} new file(s); ${updated.length} total catalogue entries`);
