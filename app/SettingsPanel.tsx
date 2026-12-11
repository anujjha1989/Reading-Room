"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import "./settings-panel.css";
import { useModalFocus } from "./useModalFocus";

type Source = { id: string; name: string; path: string; enabled: boolean };
type ScanStatus = { state: string; message?: string; before?: number; after?: number };
type SettingsState = {
  sources: Source[];
  dropFolder: string;
  status: ScanStatus;
  gaps: { total: number; withCover: number; noCover: number; noAuthor: number; poorTitle: number };
  catalogueModified: string | null;
  libgen?: boolean;
};
type GapBook = { id: string; title: string; author: string; format: string };
type GapResult = { count: number; items: GapBook[] };
type Page = "root" | "imports" | "sources" | "source" | "add" | "maintenance" | "drop" | "gaps" | "gap-list" | "theme" | "about" | "summaries" | "downloads";
type SummaryQueueItem = { id: string; title: string; author: string; writer: string; status: string };
type SummarySettings = { active: SummaryQueueItem | null; waiting: SummaryQueueItem[]; writer: "iphone" | "claude"; claudeAvailable: boolean };
const summarySettingsPath = "/api/app/summaries";
type Theme = "system" | "light" | "dark";

const number = (n: number) => n.toLocaleString();
const post = (body: object): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.error || `Request failed (${response.status})`), { status: response.status });
  return body as T;
}
function savedTheme(): Theme {
  try {
    const value = localStorage.getItem("reading-room-theme");
    return value === "light" || value === "dark" ? value : "system";
  } catch { return "system"; }
}
const themeLabels: Record<Theme, string> = { system: "Match device", light: "Light", dark: "Dark" };
type IconName = "folder" | "refresh" | "chart" | "sun" | "info" | "plus" | "book";
function SettingIcon({ name }: { name: IconName }) {
  return <span className="rr-settings-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === "folder" && <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />}
    {name === "refresh" && <><path d="M20 11a8 8 0 1 0-.6 4" /><path d="M20 5v6h-6" /></>}
    {name === "chart" && <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />}
    {name === "sun" && <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" /></>}
    {name === "info" && <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>}
    {name === "plus" && <path d="M12 5v14M5 12h14" />}
    {name === "book" && <><path d="M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2Z" /><path d="M8 3v18" /></>}
  </svg></span>;
}

function Row({ title, sub, value, icon, onClick, pressed, danger = false, disabled = false }: { title: string; sub?: string; value?: string; icon?: IconName; onClick?: () => void; pressed?: boolean; danger?: boolean; disabled?: boolean }) {
  const contents = <>{icon && <SettingIcon name={icon} />}<span className="rr-settings-row-text"><strong>{title}</strong>{sub && <small>{sub}</small>}</span>{value && <span className="rr-settings-value">{value}</span>}{onClick && <span className="rr-settings-chevron" aria-hidden="true">›</span>}</>;
  return onClick ? <button type="button" className={`rr-settings-row${danger ? " danger" : ""}`} onClick={onClick} aria-pressed={pressed} disabled={disabled}>{contents}</button> : <div className="rr-settings-row">{contents}</div>;
}
function Group({ children, label, footer }: { children: ReactNode; label?: string; footer?: ReactNode }) {
  return <section className="rr-settings-section">{label && <h2>{label}</h2>}<div className="rr-settings-rows">{children}</div>{footer && <p className="rr-settings-footer">{footer}</p>}</section>;
}

type EbookResult = {
  id: string; title: string; author: string; publisher: string;
  year: string; language: string; size: string;
};

async function waitForImport(id: string, signal?: AbortSignal) {
  for (let attempt = 0; attempt < 42 && !signal?.aborted; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1800));
    // Applying a new catalogue can briefly restart the Pi web service.
    const progress = await api<{ indexed: boolean; status: string }>(`/api/settings/ebook-import?id=${id}`, { signal }).catch(() => null);
    if (progress?.indexed) return true;
    if (attempt >= 3 && progress?.status === "failed") return false;
  }
  return false;
}

type UploadResult = { id: string; title: string; indexed: boolean; queued: boolean };
type UploadMessage = { id?: string; title: string; message: string };

function BookUploads({ dropFolder, libgen, onFind, onCatalogueChanged, importedBookReady, onOpenImportedBook }: {
  dropFolder: string; libgen?: boolean; onFind: () => void; onCatalogueChanged: () => void;
  importedBookReady: (id: string) => boolean; onOpenImportedBook: (id: string) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState("");
  const [dragging, setDragging] = useState(false);
  const [results, setResults] = useState<UploadMessage[]>([]);
  useEffect(() => () => active.current?.abort(), []);

  async function upload(files: File[]) {
    if (!files.length || active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setResults([]);
    try {
      for (const file of files) {
        if (signal.aborted) break;
        try {
          if (!/\.(epub|pdf)$/i.test(file.name) || !file.size || file.size > 100 * 1024 * 1024) {
            throw new Error("Choose an EPUB or PDF up to 100 MB.");
          }
          setBusy(`Uploading ${file.name} · 0%`);
          const started = await api<{ uploadId: string; chunkBytes: number }>("/api/settings/ebook-upload",
            { ...post({ name: file.name, size: file.size }), signal });
          let offset = 0;
          let job: UploadResult | undefined;
          while (offset < file.size) {
            const end = Math.min(offset + started.chunkBytes, file.size);
            const result = await api<UploadResult | { received: number }>(
              `/api/settings/ebook-upload?id=${encodeURIComponent(started.uploadId)}&offset=${offset}`,
              { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: await file.slice(offset, end).arrayBuffer(), signal },
            );
            if ("id" in result) { job = result; break; }
            if (result.received !== end) throw new Error("The upload was interrupted. Choose the file again.");
            offset = end;
            setBusy(`Uploading ${file.name} · ${Math.floor(offset / file.size * 100)}%`);
          }
          if (!job) throw new Error("The upload was interrupted. Choose the file again.");
          setBusy(`Indexing ${job.title}…`);
          const indexed = job.indexed || (job.queued && await waitForImport(job.id, signal));
          if (signal.aborted) break;
          setResults(previous => [...previous, { id: indexed ? job.id : undefined, title: job.title,
            message: indexed ? "Book added to Recently added." : "Saved to New Imports. It may take a moment to appear in the library." }]);
          onCatalogueChanged();
        } catch (error) {
          if (!signal.aborted) setResults(previous => [...previous,
            { title: file.name, message: error instanceof Error ? error.message : "Could not upload the file." }]);
        }
      }
    } finally {
      active.current = null;
      if (!signal.aborted) setBusy("");
    }
  }

  return <>
    <div className="rr-book-drop-zone" data-dragging={dragging}
      onDragOver={event => { if (!busy && event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={event => { event.preventDefault(); setDragging(false); void upload(Array.from(event.dataTransfer.files)); }}>
      <input ref={picker} type="file" accept=".epub,.pdf,application/epub+zip,application/pdf" multiple hidden
        onChange={event => { const files = Array.from(event.currentTarget.files || []); event.currentTarget.value = ""; void upload(files); }} />
      <Group footer={`Files are saved to ${dropFolder}. Once indexed, they appear in Recently added.`}>
        <Row icon="plus" title="Choose files" sub="EPUB or PDF · up to 100 MB each" onClick={() => picker.current?.click()} disabled={Boolean(busy)} />
        {libgen && <Row icon="book" title="Find EPUBs" sub="Search by title or author" onClick={onFind} disabled={Boolean(busy)} />}
      </Group>
    </div>
    {busy && <p className="rr-settings-footer" role="status">{busy}</p>}
    <div role="status">
      {results.map((result, index) => <section className="rr-book-upload-result" key={`${result.title}:${index}`}>
        <strong>{result.title}</strong><p>{result.message}</p>
        {result.id && <div className="rr-settings-actions"><button type="button" className="rr-settings-primary"
          disabled={Boolean(busy) || !importedBookReady(result.id)} onClick={() => onOpenImportedBook(result.id!)}>Open book</button></div>}
      </section>)}
    </div>
  </>;
}

function EbookDownloads({ dropFolder, onCatalogueChanged }: { dropFolder: string; onCatalogueChanged: () => void }) {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [page, setPage] = useState(0);
  const [books, setBooks] = useState<EbookResult[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const lifecycle = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);

  async function search(term: string, wantedPage: number) {
    if (busy || term.trim().length < 3) return;
    setBusy("Searching LibGen…");
    setMessage("");
    try {
      const params = new URLSearchParams({ q: term, page: String(wantedPage) });
      const result = await api<{ books: EbookResult[]; hasMore: boolean }>(`/api/settings/ebook-search?${params}`, { signal: lifecycle.current?.signal });
      setSubmitted(term);
      setPage(wantedPage);
      setBooks(old => wantedPage === 1 ? result.books : [...new Map([...old, ...result.books].map(book => [book.id, book])).values()]);
      setHasMore(result.hasMore && wantedPage < 20);
      if (!result.books.length) setMessage(result.hasMore && wantedPage < 20
        ? "No English EPUBs on this page. Try More results."
        : wantedPage === 1 ? "No English EPUBs found. Try the title and surname together." : "No more English EPUBs found.");
    } catch (error) {
      if (!lifecycle.current?.signal.aborted) setMessage(error instanceof Error ? error.message : "Search failed.");
    } finally { setBusy(""); }
  }

  async function download(book: EbookResult) {
    if (busy) return;
    const signal = lifecycle.current?.signal;
    setBusy("Downloading and verifying EPUB…");
    setMessage("");
    try {
      type ImportStatus = { id?: string; indexed?: boolean; downloading?: boolean; queued?: boolean };
      const path = "/api/settings/ebook-import";
      let job = await api<ImportStatus>(path, { ...post({ id: book.id }), signal }).catch(error => {
        if (error.status === 504) return { downloading: true } as ImportStatus;
        throw error;
      });
      for (let attempt = 0; job.downloading && attempt < 42 && !signal?.aborted; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1800));
        job = await api<ImportStatus>(`${path}?id=${encodeURIComponent(book.id)}`, { signal }).catch(error => {
          if (error.status === 504 || error instanceof TypeError) return { downloading: true };
          throw error;
        });
      }
      if (signal?.aborted) return;
      if (!job.id) {
        setMessage("The download is still unconfirmed. Check Recently added or try this edition again.");
        return;
      }
      if (job.queued === false) {
        setMessage("EPUB saved. Use Sync new additions to add it to your library.");
        return;
      }
      if (!job.indexed) {
        setBusy("Adding the EPUB to your library…");
        const indexed = await waitForImport(job.id, signal);
        if (!indexed) {
          setMessage("EPUB saved. If it does not appear, use Sync new additions.");
          return;
        }
      }
      setMessage("EPUB is in your library.");
      onCatalogueChanged();
    } catch (error) {
      if (!signal?.aborted) setMessage(error instanceof Error ? error.message : "Could not import the EPUB.");
    } finally { setBusy(""); }
  }

  return <>
    <Group footer={`EPUBs are saved to ${dropFolder}.`}>
      <form className="rr-settings-form" onSubmit={event => { event.preventDefault(); void search(query.trim(), 1); }}>
        <label htmlFor="rr-ebook-query">Book title or author</label>
        <input id="rr-ebook-query" type="search" value={query} onChange={event => setQuery(event.target.value)} maxLength={120} />
        <div className="rr-settings-actions rr-ebook-search-actions">
          <button type="submit" className="rr-settings-primary" disabled={Boolean(busy) || query.trim().length < 3}>Search LibGen</button>
        </div>
      </form>
    </Group>
    {(busy || message) && <p className="rr-settings-footer" role="status">{busy || message}</p>}
    {books.length > 0 && <Group label="English EPUB results">
      {books.map(book => <Row key={book.id} title={book.title} sub={[book.author, book.publisher, book.year, book.language, book.size].filter(Boolean).join(" · ")}
        value="Download" disabled={Boolean(busy)} onClick={() => { void download(book); }} />)}
    </Group>}
    {hasMore && <div className="rr-settings-actions rr-ebook-pagination">
      <button type="button" className="rr-settings-secondary" disabled={Boolean(busy)} onClick={() => { void search(submitted, page + 1); }}>More results</button>
    </div>}
  </>;
}

type Props = { entry: "root" | "imports"; importedBookReady: (id: string) => boolean; onOpenImportedBook: (id: string) => void; version: string; closing: boolean; onClose: () => void; onRefresh: () => void; onCatalogueChanged: () => void; onThemeChange: (theme: Theme) => void };
export default function SettingsPanel({ entry, importedBookReady, onOpenImportedBook, version, closing, onClose, onRefresh, onCatalogueChanged, onThemeChange }: Props) {
  const [state, setState] = useState<SettingsState | null>(null);
  const [error, setError] = useState("");
  const [page, setPage] = useState<Page>(entry);
  const [sourceId, setSourceId] = useState("");
  const [gap, setGap] = useState<{ kind: "cover" | "author" | "title"; title: string } | null>(null);
  const [gapResult, setGapResult] = useState<GapResult | null>(null);
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const previousScan = useRef<string | null>(null);
  const overlay = useRef<HTMLDivElement>(null);
  useModalFocus(overlay);
  const [summaries, setSummaries] = useState<SummarySettings | null>(null);
  const [summaryError, setSummaryError] = useState("");
  const [selectedSummaries, setSelectedSummaries] = useState<string[]>([]);
  const summaryRevision = useRef(0);
  const nativeApp = typeof window !== "undefined" && window.location.hostname === "127.0.0.1" && /ReadingRoomApp\//.test(navigator.userAgent);
  const selectedWaiting = summaries?.waiting.filter((item) => selectedSummaries.includes(item.id)) ?? [];

  // Detect the native capability without adding controls to the public website.
  // Refresh only while this page is visible, with no overlapping polling requests.
  useEffect(() => {
    if (!nativeApp) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refreshSummaries = async () => {
      const revision = summaryRevision.current;
      try {
        const next = await api<SummarySettings>(summarySettingsPath, { signal: controller.signal, cache: "no-store" });
        if (!controller.signal.aborted && revision === summaryRevision.current) { setSummaries(next); setSummaryError(""); }
      } catch (cause) {
        if (!controller.signal.aborted && page === "summaries") setSummaryError(cause instanceof Error ? cause.message : "Could not read the queue");
      } finally {
        if (!controller.signal.aborted && page === "summaries") timer = setTimeout(() => { void refreshSummaries(); }, 2000);
      }
    };
    void refreshSummaries();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [nativeApp, page]);

  const reload = useCallback(async () => {
    try { setState(await api<SettingsState>("/api/settings/state")); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load settings"); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    if (page !== "maintenance" || state?.status?.state !== "running") return;
    const timer = setInterval(() => { void reload(); }, 2500);
    return () => clearInterval(timer);
  }, [page, state?.status?.state, reload]);
  useEffect(() => {
    const current = state?.status?.state;
    if (previousScan.current === "running" && current && current !== "running") {
      setToast(current === "failed" ? "Scan failed" : "Scan complete");
    }
    if (current) previousScan.current = current;
  }, [state?.status?.state]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3200);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => { if (overlay.current) overlay.current.scrollTop = 0; }, [page]);

  const back = useCallback(() => {
    if (page === "source" || page === "add") setPage("sources");
    else if (page === "drop") setPage("maintenance");
    else if (page === "gap-list") setPage("gaps");
    else setPage(entry);
  }, [page, entry]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      if (page === entry) onClose(); else back();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [page, entry, back, onClose]);

  async function mutate<T>(request: () => Promise<T>, update: (result: T) => void, message: string, next?: Page) {
    if (busy) return;
    setBusy(true);
    try { update(await request()); setToast(message); if (next) setPage(next); }
    catch (cause) { setToast(cause instanceof Error ? cause.message : "Could not save"); }
    finally { setBusy(false); }
  }
  const changeSources = (result: { sources: Source[] }) => setState((old) => old ? { ...old, sources: result.sources } : old);
  const source = state?.sources.find((item) => item.id === sourceId);
  const openGap = async (kind: "cover" | "author" | "title", title: string) => {
    setGap({ kind, title }); setGapResult(null); setPage("gap-list");
    try { setGapResult(await api<GapResult>(`/api/settings/gaps?kind=${kind}`)); }
    catch (cause) { setToast(cause instanceof Error ? cause.message : "Could not load books"); }
  };
  const changeTheme = (value: Theme) => {
    try { value === "system" ? localStorage.removeItem("reading-room-theme") : localStorage.setItem("reading-room-theme", value); } catch { /* private mode */ }
    setTheme(value); onThemeChange(value); setToast(`Appearance: ${themeLabels[value]}`);
  };
  const changeSummaries = (body: object, message: string) => {
    summaryRevision.current += 1;
    void mutate(() => api<SummarySettings>(summarySettingsPath, post(body)), (next) => {
      summaryRevision.current += 1;
      setSummaries(next); setSummaryError(""); setSelectedSummaries([]);
    }, message);
  };
  const scanLine = () => {
    if (!state) return "";
    if (state.status?.state === "running") return state.status.message || "Scan in progress…";
    if (state.status?.state === "failed") return state.status.message || "The last scan failed.";
    const when = state.catalogueModified ? new Date(state.catalogueModified).toLocaleString() : "never";
    const counts = state.status?.before != null && state.status.after != null ? ` · last run ${number(state.status.before)} → ${number(state.status.after)}` : "";
    return `${number(state.gaps.total)} books · catalogue updated ${when}${counts}`;
  };

  const titles: Record<Page, string> = { root: "Settings", imports: "Add Books", sources: "Library sources", source: source?.name || "Source", add: "Add a folder", maintenance: "Library maintenance", drop: "Drop folder", gaps: "Metadata & artwork", "gap-list": gap?.title || "Books", theme: "Appearance", about: "About", summaries: "Summaries", downloads: "Find EPUBs" };
  const action = (label: string, onClick: () => void, secondary = false, disabled = false) => <button type="button" className={secondary ? "rr-settings-secondary" : "rr-settings-primary"} onClick={onClick} disabled={busy || disabled}>{label}</button>;

  return <div ref={overlay} id="rr-settings-overlay" className={`rr-settings${page === "imports" ? " rr-add-books-settings" : ""}${closing ? " rr-settings-closing" : ""}`} role="dialog" aria-modal="true" aria-label={entry === "imports" ? titles[page] : "Library settings"}>
    <div className="rr-settings-wrap">
      <header className="rr-settings-head">
        {page === entry ? <span className="rr-settings-back-spacer" /> : <button type="button" aria-label="Back" className="rr-settings-back" onClick={back}>‹</button>}
        <h1>{titles[page]}</h1>
        <button type="button" id="close" aria-label={entry === "imports" ? "Close Add Books" : "Close settings"} className="rr-settings-close" onClick={onClose} autoFocus>×</button>
      </header>
      {error && !state ? <p className="rr-settings-footer" role="alert">Could not load settings: {error} {action("Retry", () => { void reload(); }, true)}</p> : !state ? <p className="rr-settings-footer">Loading settings…</p> : <>
        {page === "root" && <><Group>
          {state.libgen && <Row icon="book" title="Find EPUBs" sub="Search LibGen and import to your library" onClick={() => setPage("downloads")} />}
          <Row icon="folder" title="Library sources" sub={`${state.sources.length} folder${state.sources.length === 1 ? "" : "s"}${state.sources.filter((item) => !item.enabled).length ? ` · ${state.sources.filter((item) => !item.enabled).length} paused` : ""}`} onClick={() => setPage("sources")} />
          <Row icon="refresh" title="Library maintenance" sub={state.status?.state === "running" ? state.status.message || "Scan in progress" : state.status?.state === "failed" ? state.status.message || "Last scan failed" : `${number(state.gaps.total)} books · ${number(state.gaps.withCover)} with artwork`} onClick={() => setPage("maintenance")} />
          <Row icon="chart" title="Metadata & artwork" sub={`${number(state.gaps.noCover)} without artwork · ${number(state.gaps.noAuthor)} without an author`} onClick={() => setPage("gaps")} />
          <Row icon="sun" title="Appearance" sub={themeLabels[theme]} onClick={() => setPage("theme")} />
          {nativeApp && summaries && <Row icon="book" title="Summaries" sub={`${summaries.active ? "Writing · " : ""}${summaries.waiting.length} waiting`} onClick={() => setPage("summaries")} />}
          <Row icon="info" title="About" sub="How this works" onClick={() => setPage("about")} />
        </Group><div className="rr-settings-actions">{action("Refresh Library", onRefresh)}</div></>}
        {page === "imports" && <BookUploads dropFolder={state.dropFolder} libgen={state.libgen}
          onFind={() => setPage("downloads")} onCatalogueChanged={onCatalogueChanged}
          importedBookReady={importedBookReady} onOpenImportedBook={onOpenImportedBook} />}
        {page === "downloads" && <EbookDownloads dropFolder={state.dropFolder} onCatalogueChanged={onCatalogueChanged} />}
        {page === "summaries" && <>
          {summaryError && <p className="rr-settings-footer" role="alert">{summaryError}</p>}
          {!summaries ? <p className="rr-settings-footer">Loading summaries…</p> : <>
            <Group label="WRITTEN BY" footer="Applies to new requests. Books already queued keep their chosen writer. Claude uses your API key and may incur charges; configure its key and model in iOS Settings → Home Books.">
              <Row icon="book" title="This iPhone" sub="Apple Intelligence · free & private" value={summaries.writer === "iphone" ? "✓" : undefined} pressed={summaries.writer === "iphone"} disabled={busy} onClick={() => changeSummaries({ action: "writer", writer: "iphone" }, "Default writer saved")} />
              <Row icon="book" title="Claude" sub={summaries.claudeAvailable ? "Uses your saved API key" : "Add an API key in iOS Settings → Home Books"} value={summaries.writer === "claude" ? "✓" : undefined} pressed={summaries.writer === "claude"} disabled={busy || !summaries.claudeAvailable} onClick={() => changeSummaries({ action: "writer", writer: "claude" }, "Default writer saved")} />
            </Group>
            <Group label="CURRENT SUMMARY" footer="Keep Home Books open while generating with Apple Intelligence. Stopping preserves its notes so you can continue later.">
              {summaries.active ? <><Row icon="book" title={summaries.active.title} sub={[summaries.active.author, summaries.active.writer].filter(Boolean).join(" · ")} value={summaries.active.status} />
                <Row title="Stop current summary" danger disabled={busy || summaries.active.status === "Stopping…"} onClick={() => { if (window.confirm("Stop the current summary? Its notes will be kept. The next queued book will start automatically.")) changeSummaries({ action: "stop", id: summaries.active!.id }, "Stopping summary"); }} /></> : <Row title="Nothing being written" sub="Choose a book's Summary to start or queue it" />}
            </Group>
            <Group label={`WAITING QUEUE · ${summaries.waiting.length}`} footer="Titles run in this order, one at a time. Removing a request never deletes a saved summary or stops the current one.">
              {summaries.waiting.length ? summaries.waiting.map((item) => <Row key={item.id} icon="book" title={item.title} sub={[item.author, item.writer, item.status].filter(Boolean).join(" · ")} value={selectedSummaries.includes(item.id) ? "✓" : "Select"} pressed={selectedSummaries.includes(item.id)} disabled={busy} onClick={() => setSelectedSummaries((old) => old.includes(item.id) ? old.filter((id) => id !== item.id) : [...old, item.id])} />) : <Row title="Your queue is empty" sub="Collections still let you choose individual books or Queue All" />}
            </Group>
            {summaries.waiting.length > 0 && <div className="rr-settings-actions">
              {action(`Remove Selected${selectedWaiting.length ? ` (${selectedWaiting.length})` : ""}`, () => {
                if (window.confirm(`Remove ${selectedWaiting.length} selected request${selectedWaiting.length === 1 ? "" : "s"} from the queue? Saved summaries will be kept.`)) changeSummaries({ action: "remove", ids: selectedWaiting.map((item) => item.id) }, "Selected requests removed");
              }, false, selectedWaiting.length === 0)}
              {action("Clear Waiting Queue", () => { if (window.confirm("Clear all waiting requests? The current summary will continue and saved summaries will be kept.")) changeSummaries({ action: "clearWaiting" }, "Waiting queue cleared"); }, true)}
            </div>}
          </>}
        </>}
        {page === "sources" && <Group label="FOLDERS" footer={<>Folders are stored on your Pi. Pausing or removing one only stops it being indexed — the original files are untouched.</>}>
          {state.sources.map((item) => <Row key={item.id} icon="folder" title={item.name} sub={item.path} value={item.enabled ? "Indexed" : "Paused"} onClick={() => { setSourceId(item.id); setPage("source"); }} />)}
          <Row icon="plus" title="Add a folder" onClick={() => { setPath(""); setName(""); setPage("add"); }} />
        </Group>}
        {page === "source" && source && <Group footer="Removing a source drops its books from the catalogue at the next scan. The files stay on your Pi.">
          <Row icon="folder" title="Path" sub={source.path} />
          <Row icon="refresh" title={source.enabled ? "Pause indexing" : "Resume indexing"} sub={source.enabled ? "Included in every scan" : "Currently skipped by scans"} onClick={() => { void mutate(() => api<{ sources: Source[] }>("/api/settings/sources", post({ action: "toggle", id: source.id })), changeSources, "Saved", "sources"); }} />
          <Row icon="plus" title="Remove this source" danger onClick={() => { void mutate(() => api<{ sources: Source[] }>("/api/settings/sources", post({ action: "remove", id: source.id })), changeSources, "Source removed", "sources"); }} />
        </Group>}
        {page === "add" && <><Group><div className="rr-settings-form"><label htmlFor="rr-source-path">Folder path on the Pi</label><small>Use Books/Archive/New Imports or a full folder path starting with /.</small><input id="rr-source-path" value={path} onChange={(event) => setPath(event.target.value)} placeholder="Books/Archive/New Imports or /mnt/seagate/…" autoCapitalize="off" autoCorrect="off" spellCheck={false} /><label htmlFor="rr-source-name">Name (optional)</label><input id="rr-source-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="New Imports" /></div></Group><div className="rr-settings-actions">{action("Add source", () => { if (!path.trim()) { setToast("Enter a folder path"); return; } void mutate(() => api<{ sources: Source[] }>("/api/settings/sources", post({ action: "add", path: path.trim(), name: name.trim() })), changeSources, "Source added · run a scan to index it", "sources"); })}{action("Cancel", back, true)}</div><p className="rr-settings-footer">Use a folder on the Pi that Home Books can read.</p></>}
        {page === "maintenance" && <><div className="rr-settings-actions">{action(state.status?.state === "running" ? "Working…" : "Rescan Database", () => { void mutate(() => api<object>("/api/settings/scan", post({ mode: "full" })), () => { setState((old) => old ? { ...old, status: { state: "running", message: "Starting…" } } : old); }, "Full scan started"); }, false, state.status?.state === "running")}</div><Group>
          <Row icon="book" title="Sync new additions" sub={`Only ${state.dropFolder || "the drop folder"}`} onClick={() => { void mutate(() => api<object>("/api/settings/scan", post({ mode: "incremental" })), () => { setState((old) => old ? { ...old, status: { state: "running", message: "Starting…" } } : old); }, "Checking the drop folder"); }} />
          <Row icon="folder" title="Drop folder" sub="Where new books are dropped" value="Change" onClick={() => { setPath(state.dropFolder || ""); setPage("drop"); }} />
          <Row icon="chart" title="Review metadata & artwork" sub="Books missing covers, authors or real titles" onClick={() => setPage("gaps")} />
        </Group><p className="rr-settings-footer" aria-live="polite">{scanLine()}</p><p className="rr-settings-footer">A full scan relists everything and rebuilds the catalogue. Syncing new additions only looks in the drop folder and never removes anything.</p></>}
        {page === "drop" && <><Group><div className="rr-settings-form"><label htmlFor="rr-drop-path">Folder path on the Pi</label><small>“Sync new additions” looks here and nowhere else.</small><input id="rr-drop-path" value={path} onChange={(event) => setPath(event.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} /></div></Group><div className="rr-settings-actions">{action("Save", () => { void mutate(() => api<{ dropFolder: string }>("/api/settings/sources", post({ action: "dropFolder", path: path.trim() })), (result) => setState((old) => old ? { ...old, dropFolder: result.dropFolder } : old), "Drop folder saved", "maintenance"); })}{action("Cancel", back, true)}</div></>}
        {page === "gaps" && <Group footer={`${number(state.gaps.withCover)} of ${number(state.gaps.total)} books have artwork. Covers are read out of the book files themselves.`}>
          <Row icon="chart" title="Without artwork" value={number(state.gaps.noCover)} onClick={() => { void openGap("cover", "Without artwork"); }} />
          <Row icon="chart" title="Without an author" value={number(state.gaps.noAuthor)} onClick={() => { void openGap("author", "Without an author"); }} />
          <Row icon="chart" title="Filename-style titles" value={number(state.gaps.poorTitle)} onClick={() => { void openGap("title", "Filename-style titles"); }} />
        </Group>}
        {page === "gap-list" && <Group footer={gapResult ? `${number(gapResult.count)} book${gapResult.count === 1 ? "" : "s"}${gapResult.count > gapResult.items.length ? ` · showing the first ${number(gapResult.items.length)}` : ""}` : undefined}>
          {!gapResult ? <p className="rr-settings-footer">Loading…</p> : gapResult.items.length ? gapResult.items.map((book) => <div className="rr-settings-gap" key={book.id}><span>{book.title}{book.author && <small> · {book.author}</small>}</span><small>{book.format}</small></div>) : <p className="rr-settings-footer">Nothing here — all clear.</p>}
        </Group>}
        {page === "theme" && <Group footer="This is saved on this device, so each device you read on can differ.">
          {(["system", "light", "dark"] as const).map((value) => <Row key={value} icon="sun" title={themeLabels[value]} sub={{ system: "Follow your phone or computer", light: "Paper and ink, always", dark: "Black background, as in Books" }[value]} value={theme === value ? "✓" : undefined} pressed={theme === value} onClick={() => changeTheme(value)} />)}
        </Group>}
        {page === "about" && <Group footer="A scan lists your source folders and rebuilds the catalogue from what is actually there. Reading positions are carried across by title. Cover art is read from the book files themselves.">
          <Row icon="info" title="Version" value={version} /><Row icon="book" title="Books in the catalogue" value={number(state.gaps.total)} /><Row icon="chart" title="With artwork" value={number(state.gaps.withCover)} /><Row icon="folder" title="Source folders" value={String(state.sources.length)} />
        </Group>}
      </>}
    </div>
    {toast && <div className="rr-settings-toast" role="status">{toast}</div>}
  </div>;
}
