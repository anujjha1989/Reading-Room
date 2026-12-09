import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../server/standalone-server.mjs", import.meta.url), "utf8");
const declaration = (name) => {
  const start = source.indexOf(name);
  return source.slice(start, source.indexOf("\n}\n", start) + 3);
};
const resolver = new Function("fetch", [
  declaration("function normalized("),
  declaration("function isTruncated("),
  declaration("async function resolveFromOpenLibrary("),
  "return resolveFromOpenLibrary;",
].join("\n"));

test("cover fallback retries a subtitle and ISBN as the short title with the correct author", async () => {
  const titles = [];
  const resolveCover = resolver(async url => {
    const params = new URL(url).searchParams;
    titles.push(params.get("title"));
    assert.equal(params.get("author"), "R. F. Kuang");
    return Response.json({ docs: titles.length === 1 ? [] : [
      { title: "Babel", author_name: ["Another Writer"], cover_i: 10 },
      { title: "Babel", author_name: ["R F Kuang"] },
      { title: "Babel", author_name: ["R.F. Kuang", "Translator"], cover_i: 12468631 },
    ] });
  });
  const match = await resolveCover("Babel : Or the Necessity of Violence (9780063021440)", "R. F. Kuang");
  assert.deepEqual(titles, ["Babel : Or the Necessity of Violence", "Babel"]);
  assert.deepEqual(match, { coverId: 12468631, olTitle: "Babel" });
});

test("a transient provider error differs from a confirmed miss", async () => {
  assert.equal(await resolver(async () => new Response("", { status: 429 }))("Babel", "R. F. Kuang"), undefined);
  assert.equal(await resolver(async () => Response.json({ docs: [] }))("Babel", "R. F. Kuang"), null);
});
