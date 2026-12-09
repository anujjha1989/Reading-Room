import assert from "node:assert/strict";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(new Request("http://localhost/", { headers: { accept: "text/html" } }), {
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
  }, { waitUntil() {}, passThroughOnException() {} });
}

test("server-renders the ebook library", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /<title>Home Books<\/title>/i);
  assert.match(html, /<h1><img\b[^>]*class="home-books-mark"[^>]*src="\/home-books-icon\.svg\?v=230"[^>]*style="object-fit:contain"[^>]*\/>Books<\/h1>/);
  assert.match(html, /name="rr-react-library-chrome" content="1"/);
  const viewports = html.match(/<meta\b[^>]*name="viewport"[^>]*>/g) ?? [];
  assert.equal(viewports.length, 1, "One source-owned viewport declaration");
  assert.match(viewports[0], /maximum-scale=1, user-scalable=no/, "Home Books sets a fixed page scale");
  assert.match(viewports[0], /viewport-fit=cover/, "iOS safe-area layout must survive source generation");
  assert.match(html, /Continue/);
  assert.match(html, /aria-label="Home Books home"/);
  // Filter/sort popovers mount on interaction; browser tests cover their
  // contents. The retired Collection filter is not part of the first render.
  assert.doesNotMatch(html, /Audiobooks excluded/);
});
