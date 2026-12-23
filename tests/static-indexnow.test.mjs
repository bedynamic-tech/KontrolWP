import assert from "node:assert/strict";
import test from "node:test";
import { applyMigrations } from "../src/worker/db/migrate.ts";
import { SeoError } from "../src/worker/sites/seo.ts";
import {
  checkStaticIndexNow,
  ownAddress,
  runScheduledIndexNow,
  sitemapChanges,
  staticIndexNow,
  submitStaticIndexNow,
  switchStaticIndexNow,
} from "../src/worker/sites/static-indexnow.ts";
import { syncSite } from "../src/worker/sites/sync.ts";
import { fakeD1, migrations } from "./helpers/d1.mjs";

const site = { id: 1, url: "https://docs.test" };

const REFUSING = {
  "yandex.com": 429,
  "search.seznam.cz": 429,
  "indexnow.yep.com": 429,
  "searchadvisor.naver.com": 429,
};

/** A static site with a sitemap, and IndexNow, both answering from `state`. */
async function setup(t) {
  const db = fakeD1();
  await applyMigrations(db, migrations);
  db.sqlite.exec("INSERT INTO sites (id, kind, name, url, secret) VALUES (1, 'static', 'Docs', 'https://docs.test', '')");
  const state = { pages: { "/": "1", "/a": "1", "/b": "1" }, file: null, status: 200, sent: [], sitemapStatus: 200, others: { ...REFUSING }, tried: [] };
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (state.others[url.hostname]) {
      state.tried.push(url.hostname);
      return new Response("", { status: state.others[url.hostname] });
    }
    if (url.hostname === "api.indexnow.org") {
      state.sent.push(JSON.parse(init.body));
      if (state.status === 0) throw new Error("down");
      return new Response("", { status: state.status });
    }
    if (url.pathname === "/sitemap.xml") {
      const items = Object.entries(state.pages).map(([path, at]) => `<url><loc>https://docs.test${path}</loc>${at && `<lastmod>${at}</lastmod>`}</url>`);
      return new Response(`<urlset>${items.join("")}</urlset>`, { status: state.sitemapStatus });
    }
    if (/^\/[0-9a-f]{32}\.txt$/.test(url.pathname)) return state.file ? state.file() : new Response("", { status: 404 });
    if (url.pathname === "/") return new Response("<html></html>", { headers: { "Content-Type": "text/html" } });
    return new Response("", { status: 404 });
  };
  const env = { DB: db, SYNC_QUEUE: { send: async () => {}, sendBatch: async () => {} } };
  const { key } = await switchStaticIndexNow(env, site, true);
  state.key = key;
  state.addFile = () => (state.file = () => new Response(`${key}\n`, { headers: { "Content-Type": "text/plain" } }));
  return { env, state, urls: () => state.sent.map((body) => body.urlList) };
}

test("the key file is checked by what it says", async (t) => {
  const { env, state } = await setup(t);
  assert.match((await staticIndexNow(env, site)).live.detail, /not on the site yet/);
  state.file = () => new Response(state.key, { headers: { "Content-Type": "text/html" } });
  assert.match((await staticIndexNow(env, site)).live.detail, /web page/);
  state.file = () => new Response("other", { headers: { "Content-Type": "text/plain" } });
  assert.match((await staticIndexNow(env, site)).live.detail, /does not hold the key/);
  state.addFile();
  const ready = await staticIndexNow(env, site);
  assert.equal(ready.live.ok, true);
  assert.equal(ready.key_url, `https://docs.test/${state.key}.txt`);
});

test("nothing is submitted while it is off or the key file is missing", async (t) => {
  const { env, state } = await setup(t);
  await assert.rejects(submitStaticIndexNow(env, site, { urls: ["/a"] }), (e) => e instanceof SeoError && e.status === 409);
  state.addFile();
  await switchStaticIndexNow(env, site, false);
  await assert.rejects(submitStaticIndexNow(env, site, { urls: ["/a"] }), /Switch on/);
  assert.deepEqual(state.sent, []);
  assert.equal((await switchStaticIndexNow(env, site, true)).key, state.key);
});

test("named pages and the whole sitemap can be submitted, the sitemap not twice in a row", async (t) => {
  const { env, state, urls } = await setup(t);
  state.addFile();
  const result = await submitStaticIndexNow(env, site, { urls: ["/a", "https://docs.test/a", "/c"] });
  assert.deepEqual(state.sent[0], {
    host: "docs.test",
    key: state.key,
    keyLocation: `https://docs.test/${state.key}.txt`,
    urlList: ["https://docs.test/a", "https://docs.test/c"],
  });
  assert.deepEqual({ ...result.log[0], at: 0 }, { at: 0, auto: false, count: 2, url: "https://docs.test/a", status: 200 });
  await assert.rejects(submitStaticIndexNow(env, site, { urls: ["https://other.test/"] }), /not an address on this site/);
  state.status = 429;
  assert.equal((await submitStaticIndexNow(env, site, { all: true })).log[0].status, 429);
  state.status = 202;
  await submitStaticIndexNow(env, site, { all: true });
  assert.equal(urls()[2].length, 3);
  await assert.rejects(submitStaticIndexNow(env, site, { all: true }), /10 minutes/);
});

test("a sync sends what is new, changed or gone since the last one", async (t) => {
  const { env, state, urls } = await setup(t);
  state.addFile();
  await syncSite(env, 1);
  await syncSite(env, 1);
  assert.deepEqual(urls(), []);
  state.pages = { "/": "1", "/a": "2", "/c": "2" };
  await syncSite(env, 1);
  assert.deepEqual(urls(), [["https://docs.test/c", "https://docs.test/a", "https://docs.test/b"]]);
  await syncSite(env, 1);
  assert.equal(state.sent.length, 1);
  assert.equal((await staticIndexNow(env, site)).log[0].auto, true);
});

test("changes wait for the key file, a readable sitemap and IndexNow", async (t) => {
  const { env, state, urls } = await setup(t);
  await checkStaticIndexNow(env, site);
  state.pages["/c"] = "1";
  await checkStaticIndexNow(env, site);
  assert.deepEqual(urls(), []);
  state.addFile();
  state.sitemapStatus = 500;
  await checkStaticIndexNow(env, site);
  assert.deepEqual(urls(), []);
  state.sitemapStatus = 200;
  state.status = 0;
  await checkStaticIndexNow(env, site);
  state.status = 200;
  await checkStaticIndexNow(env, site);
  await checkStaticIndexNow(env, site);
  assert.deepEqual(urls(), [["https://docs.test/c"], ["https://docs.test/c"]]);
});

test("the cron reads a site once an hour", async (t) => {
  const { env } = await setup(t);
  const now = Math.floor(Date.now() / 1000);
  assert.equal(await runScheduledIndexNow(env, now), 1);
  assert.equal(await runScheduledIndexNow(env, now + 60), 0);
  assert.equal(await runScheduledIndexNow(env, now + 3700), 1);
  await switchStaticIndexNow(env, site, false);
  assert.equal(await runScheduledIndexNow(env, now + 9000), 0);
});

test("dates that all change at once, and a site that moved, are not changes", () => {
  assert.deepEqual(sitemapChanges({ a: "1", b: "1" }, { a: "2", b: "2" }), []);
  assert.deepEqual(sitemapChanges({ a: "1", b: "1" }, { a: "2", b: "2", c: "2" }), ["c"]);
  assert.deepEqual(sitemapChanges({ a: "1", b: "1" }, { a: "2", b: "1" }), ["a"]);
  assert.deepEqual(sitemapChanges({ a: "", b: "" }, { a: "", b: "" }), []);
  assert.deepEqual(sitemapChanges({ a: "1" }, { x: "1" }), []);
  assert.deepEqual(sitemapChanges({ a: "1", b: "1" }, { a: "1" }, false), []);
});

test("only addresses on the site count, with or without www", () => {
  assert.equal(ownAddress("/x#y", site.url), "https://docs.test/x");
  assert.equal(ownAddress("https://www.docs.test/x", site.url), "https://www.docs.test/x");
  for (const bad of ["https://b.test/", "//b.test/x", "https://u@docs.test/", "https://docs.test:8443/", "javascript:1", "https://docs.test.b.test/"])
    assert.equal(ownAddress(bad, site.url), null, bad);
});

test("a busy IndexNow address is passed over for one that accepts", async (t) => {
  const { env, state } = await setup(t);
  state.addFile();
  state.status = 429;
  state.others["search.seznam.cz"] = 200;
  let [entry] = (await submitStaticIndexNow(env, site, { urls: ["/a"] })).log;
  assert.equal(entry.status, 200);
  assert.equal(entry.via, "Seznam");
  assert.deepEqual(state.tried, ["yandex.com", "search.seznam.cz"]);

  state.others["search.seznam.cz"] = 403;
  [entry] = (await submitStaticIndexNow(env, site, { urls: ["/a"] })).log;
  assert.equal(entry.status, 429);
  assert.equal("via" in entry, false);
});

test("a refusal of the submission itself is not sent elsewhere", async (t) => {
  const { env, state } = await setup(t);
  state.addFile();
  state.status = 422;
  assert.equal((await submitStaticIndexNow(env, site, { urls: ["/a"] })).log[0].status, 422);
  assert.deepEqual(state.tried, []);
});
