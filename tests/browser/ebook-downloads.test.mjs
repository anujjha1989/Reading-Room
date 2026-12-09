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
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, serviceWorkers: "block", colorScheme: engine === "webkit" ? "dark" : "light" });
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
    assert.equal(new URL(route.request().url()).searchParams.get("q"), "Disgrace Coetzee");
    await route.fulfill({ json: { books: [{ id, title: "Disgrace", author: "J. M. Coetzee", publisher: "Penguin Books", year: "2008", language: "English", size: "445 kB" }], hasMore: false } });
  });
  await page.route("**/api/settings/ebook-import**", async route => {
    if (route.request().method() === "POST") {
      posts++;
      assert.deepEqual(route.request().postDataJSON(), { id });
      return route.fulfill({ status: 202, json: { id: libraryID, indexed: false } });
    }
    assert.equal(new URL(route.request().url()).searchParams.get("id"), libraryID);
    if (++polls === 1) return route.fulfill({ status: 502 });
    indexed = true;
    return route.fulfill({ json: { indexed: true } });
  });

  await page.goto(preview.url);
  await page.getByRole("button", { name: "Library settings" }).click();
  await page.getByRole("button", { name: /Find EPUBs/ }).click();
  await page.getByRole("searchbox", { name: "Book title or author" }).fill("Disgrace Coetzee");
  await page.getByRole("button", { name: "Search LibGen" }).click();
  const edition = page.getByRole("button", { name: /Disgrace.*English.*Download/ });
  await edition.waitFor();
  assert.equal(posts, 0, "search never starts a download");
  await edition.click();
  await page.getByRole("status").filter({ hasText: "EPUB is in your library." }).waitFor();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.getByRole("button", { name: "Browse full library" }).click();
  await page.getByText("Imported EPUB", { exact: true }).first().waitFor();
  assert.equal(posts, 1);
  assert.deepEqual(errors, []);
});
