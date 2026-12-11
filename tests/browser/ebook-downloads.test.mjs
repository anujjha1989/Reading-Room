import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { reliabilityPreview } from "./reliability-preview.mjs";

const browsers = await import(process.env.HOME_BOOKS_PLAYWRIGHT ? pathToFileURL(process.env.HOME_BOOKS_PLAYWRIGHT).href : "playwright");
for (const engine of ["chromium", "webkit"]) test(`${engine}: download a selected EPUB and refresh the library after indexing`, { timeout: 45_000 }, async t => {
  const preview = await reliabilityPreview();
  t.after(() => preview.close());
  const browser = await browsers[engine].launch(engine === "chromium" && process.env.READING_ROOM_CHROME ? { executablePath: process.env.READING_ROOM_CHROME } : {});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 393, height: 660 }, isMobile: true, hasTouch: true, serviceWorkers: "block", colorScheme: engine === "webkit" ? "dark" : "light" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const id = "0123456789abcdef0123456789abcdef";
  const libraryID = "L" + "a".repeat(40);
  let indexed = false;
  let polls = 0;
  let posts = 0;
  await page.route("**/catalog.json", route => route.fulfill({
    json: indexed ? [{ id: libraryID, title: "Imported EPUB", author: "Fixture Author", format: "EPUB", source: "Local" }] : [],
  }));
  await page.route("**/api/settings/state", route => route.fulfill({
    json: { libgen: true, sources: [], dropFolder: "Books/Archive/New Imports", status: { state: "idle" },
      gaps: { total: 0, withCover: 0, noCover: 0, noAuthor: 0, poorTitle: 0 } },
  }));
  await page.route("**/api/settings/ebook-search?**", async route => {
    const params = new URL(route.request().url()).searchParams;
    assert.equal(params.get("q"), "Disgrace Coetzee");
    const book = { id, title: "Disgrace", author: "J. M. Coetzee", publisher: "Penguin Books", year: "2008", language: "English", size: "445 kB" };
    const firstPage = Array.from({ length: 16 }, (_, index) => ({ ...book, id: String(index), title: `Other EPUB ${index}` }));
    await route.fulfill({ json: params.get("page") === "1"
      ? { books: firstPage, hasMore: true }
      : { books: [book], hasMore: false } });
  });
  await page.route("**/api/settings/ebook-import**", async route => {
    if (route.request().method() === "POST") {
      posts++;
      assert.deepEqual(route.request().postDataJSON(), { id });
      return route.fulfill({ status: 504 });
    }
    const statusId = new URL(route.request().url()).searchParams.get("id");
    if (statusId === id) return route.fulfill({ json: { id: libraryID, indexed: false } });
    assert.equal(statusId, libraryID);
    if (++polls === 1) return route.fulfill({ status: 502 });
    indexed = true;
    return route.fulfill({ json: { indexed: true } });
  });

  await page.goto(preview.url);
  await page.getByRole("button", { name: "Library settings" }).click();
  await page.getByRole("button", { name: /Find EPUBs/ }).click();
  const pinch = await page.getByRole("searchbox").evaluate(input => ({
    touchAction: getComputedStyle(document.querySelector("#rr-settings-overlay")).touchAction,
    canceled: ["gesturestart", "gesturechange"].every(type =>
      !input.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))),
  }));
  assert.deepEqual(pinch, { touchAction: "pan-y", canceled: true });
  await page.getByRole("searchbox", { name: "Book title or author" }).fill("Disgrace Coetzee");
  await page.getByRole("button", { name: "Search LibGen" }).click();
  const more = page.getByRole("button", { name: "More results" });
  await more.waitFor();
  const bounds = await more.boundingBox();
  const bottom = await page.evaluate(() => visualViewport.height + visualViewport.offsetTop);
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= bottom - 12,
    `the pagination button is fully above the phone's bottom edge: ${JSON.stringify({ bounds, bottom })}`);
  await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  const edition = page.getByRole("button", { name: /Disgrace.*English.*Download/ });
  await edition.waitFor();
  assert.equal(await more.count(), 0);
  assert.equal(posts, 0, "search never starts a download");
  await edition.click();
  await page.getByRole("status").filter({ hasText: "EPUB is in your library." }).waitFor();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.getByRole("button", { name: "Browse full library" }).click();
  await page.getByText("Imported EPUB", { exact: true }).first().waitFor();
  assert.equal(posts, 1);
  assert.deepEqual(errors, []);
});

for (const engine of ["chromium", "webkit"]) test(`${engine}: Add Books uploads from the file picker and shows the indexed book`, { timeout: 35_000 }, async t => {
  const fixture = Buffer.alloc(5 * 1024 * 1024, 42);
  const libraryID = "L" + "b".repeat(40);
  const uploadId = "fake-upload-ID";
  let indexed = false;
  let uploads = 0;
  let offset = 0;
  const preview = await reliabilityPreview({ async handleRequest(request, response) {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname !== "/api/settings/ebook-upload") return false;
    const parts = [];
    for await (const chunk of request) parts.push(chunk);
    const body = Buffer.concat(parts);
    const send = (status, payload) => {
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
      return true;
    };
    if (request.method === "POST") {
      assert.deepEqual(JSON.parse(body), { name: "Direct import.epub", size: fixture.length });
      return send(201, { uploadId, chunkBytes: 2 * 1024 * 1024 });
    }
    uploads++;
    assert.equal(url.searchParams.get("id"), uploadId);
    assert.equal(Number(url.searchParams.get("offset")), offset);
    assert.equal(request.headers["content-type"], "application/octet-stream");
    const length = Math.min(2 * 1024 * 1024, fixture.length - offset);
    assert.ok(body.equals(fixture.subarray(offset, offset + length)), "server received the selected file bytes");
    offset += length;
    return send(202, offset < fixture.length ? { received: offset }
      : { id: libraryID, title: "Fixture for direct import", indexed: false, queued: true });
  } });
  t.after(() => preview.close());
  const browser = await browsers[engine].launch(engine === "chromium" && process.env.READING_ROOM_CHROME ? { executablePath: process.env.READING_ROOM_CHROME } : {});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 393, height: 740 }, isMobile: true, hasTouch: true, serviceWorkers: "block", colorScheme: "dark" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/catalog.json", route => route.fulfill({ json: indexed ? [{
    id: libraryID, title: "Fixture for direct import", author: "Fixture Author", format: "EPUB", source: "Local", modified: "2026-12-10",
  }] : [] }));
  await page.route("**/api/settings/state", route => route.fulfill({
    json: { libgen: true, sources: [], dropFolder: "Books/Archive/New Imports", status: { state: "idle" },
      gaps: { total: 0, withCover: 0, noCover: 0, noAuthor: 0, poorTitle: 0 } },
  }));
  await page.route("**/api/settings/ebook-import?**", route => {
    indexed = true;
    return route.fulfill({ json: { indexed: true } });
  });

  await page.goto(preview.url);
  await page.getByRole("button", { name: "Browse full library" }).click();
  const add = page.getByRole("button", { name: "Add Books", exact: true });
  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 740 });
    const geometry = await add.evaluate(button => {
      const bounds = button.getBoundingClientRect();
      const glyph = button.querySelector("svg").getBoundingClientRect();
      const title = document.createRange();
      title.selectNodeContents(document.querySelector(".hero h1"));
      const filter = document.querySelector("#rr-filter-btn").getBoundingClientRect();
      return {
        x: glyph.x + glyph.width / 2 - bounds.x - bounds.width / 2,
        y: glyph.y + glyph.height / 2 - bounds.y - bounds.height / 2,
        width: bounds.width,
        afterTitle: bounds.left - title.getBoundingClientRect().right,
        beforeFilter: filter.left - bounds.right,
      };
    });
    assert.ok(Math.abs(geometry.x) < 1 && Math.abs(geometry.y) < 1, JSON.stringify(geometry));
    assert.equal(geometry.width, 44);
    assert.ok(geometry.afterTitle >= 6 && Math.abs(geometry.beforeFilter) < 1, JSON.stringify({width, ...geometry}));
  }
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Add Books" });
  const picker = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: /Choose files/ }).click();
  await (await picker).setFiles({ name: "Direct import.epub", mimeType: "application/epub+zip", buffer: fixture });
  await dialog.getByText("Book added to Recently added.", { exact: true }).waitFor();
  const open = dialog.getByRole("button", { name: "Open book", exact: true });
  await page.waitForFunction(() => [...document.querySelectorAll("#rr-settings-overlay button")].some(button =>
    button.textContent === "Open book" && !button.disabled));
  await open.waitFor();
  await dialog.getByRole("button", { name: "Close Add Books" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const shelf = page.locator(".smart-shelf").filter({ has: page.getByRole("heading", { name: "Recently added", exact: true }) });
  await shelf.locator(".shelf-book > strong").getByText("Fixture for direct import", { exact: true }).waitFor();
  assert.equal(uploads, 3);
  assert.deepEqual(errors, []);
});
