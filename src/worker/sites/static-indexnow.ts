import type { IndexNow, IndexNowSubmission, IndexNowSubmit, SeoFileCheck, SiteSummary } from "../../shared/types.ts";
import { SeoError } from "./seo.ts";
import { readSitemap } from "./sitemap.ts";

/**
 * Where to submit, tried in order until one accepts. Each shares what it gets
 * with every IndexNow search engine. The shared address comes first, but it
 * limits by sender, and a Worker sends from addresses it shares with every
 * other Cloudflare customer, so it can refuse a site's very first submission.
 * Bing is left out: it refuses Workers in the same way.
 */
const ENDPOINTS: [url: string, name: string | null][] = [
  ["https://api.indexnow.org/indexnow", null],
  ["https://yandex.com/indexnow", "Yandex"],
  ["https://search.seznam.cz/indexnow", "Seznam"],
  ["https://indexnow.yep.com/indexnow", "Yep"],
  ["https://searchadvisor.naver.com/indexnow", "Naver"],
];
const LOG_SIZE = 20;
/** Submitting every page is for site-wide changes, not something to repeat. */
const ALL_GAP = 10 * 60;
/** The sitemap is read this often between syncs. */
const CHECK_GAP = 60 * 60;
/** Sites read per cron run, so one run stays within a Worker's request limit. */
const CHECKS_PER_RUN = 2;
/** D1 refuses a row over 2 MB; a list near that is not kept, so changes are not noticed. */
const MAX_STORED = 1_500_000;

type Site = Pick<SiteSummary, "id" | "url">;
type Pages = Record<string, string>;

interface Row {
  enabled: number;
  key: string;
  pages: string | null;
  log: string;
  all_at: number | null;
}

const seconds = () => Math.floor(Date.now() / 1000);

const load = (env: Env, siteId: number) =>
  env.DB.prepare("SELECT enabled, key, pages, log, all_at FROM static_indexnow WHERE site_id = ?").bind(siteId).first<Row>();

function parse<T>(json: string | null, fallback: T): T {
  try {
    return json ? (JSON.parse(json) as T) : fallback;
  } catch {
    return fallback;
  }
}

const keyUrl = (origin: string, key: string) => `${origin}/${key}.txt`;

/** A full address on the site from a path or address, without its #fragment; null when it is on another site. www. counts as the same site. */
export function ownAddress(value: string, siteUrl: string): string | null {
  const site = new URL(siteUrl);
  let url: URL;
  try {
    url = new URL(value.trim(), site.origin);
  } catch {
    return null;
  }
  const bare = (host: string) => host.replace(/^www\./, "");
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port !== site.port) return null;
  if (bare(url.hostname) !== bare(site.hostname)) return null;
  url.hash = "";
  return url.href;
}

/** Whether the owner has put the key file on the site. Many static hosts answer every address with a page, so the text is compared. */
async function checkKeyFile(siteUrl: string, key: string): Promise<SeoFileCheck> {
  let response: Response;
  try {
    response = await fetch(keyUrl(new URL(siteUrl).origin, key), {
      headers: { Accept: "text/plain", "User-Agent": "KontrolWP", "Cache-Control": "no-cache" },
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, detail: "KontrolWP could not reach the site to look for the file." };
  }
  if (response.status === 404) return { ok: false, detail: "The file is not on the site yet." };
  if (!response.ok) return { ok: false, detail: `The site answered with status ${response.status} for the file.` };
  if ((response.headers.get("Content-Type") ?? "").includes("html")) {
    await response.body?.cancel();
    return { ok: false, detail: "The site answered with a web page, so the file is not there yet." };
  }
  const text = (await response.text().catch(() => "")).trim();
  return text === key
    ? { ok: true, detail: "The file is in place." }
    : { ok: false, detail: "The file is there, but it does not hold the key." };
}

const accepted = (status: number | null) => status === 200 || status === 202;
/** Not taking submissions right now, which says nothing about the addresses sent. */
const busy = (status: number | null) => status === 0 || status === 429 || (status ?? 0) >= 500;

/** One request to IndexNow. Unless an endpoint accepts it, the first one's answer stands. */
async function post(body: string): Promise<{ status: number; via: string | null }> {
  let first: number | null = null;
  for (const [url, via] of ENDPOINTS) {
    let status: number;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8", "User-Agent": "KontrolWP" },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      await response.body?.cancel();
      status = response.status;
    } catch {
      status = 0;
    }
    if (accepted(status)) return { status, via };
    first ??= status;
    if (!busy(first)) break;
  }
  return { status: first ?? 0, via: null };
}

/** Send addresses to IndexNow, one request per host since each must name its own. Returns the entry for the list. */
async function send(key: string, urls: string[], auto: boolean): Promise<IndexNowSubmission> {
  const hosts = new Map<string, string[]>();
  for (const url of urls) {
    const { origin } = new URL(url);
    hosts.set(origin, [...(hosts.get(origin) ?? []), url]);
  }
  let status = 200;
  let via: string | null = null;
  for (const [origin, urlList] of hosts) {
    const answer = await post(JSON.stringify({ host: new URL(origin).host, key, keyLocation: keyUrl(origin, key), urlList }));
    via ??= answer.via;
    // One entry covers them all, so it shows a refusal over an acceptance.
    if (status === 200 || (status === 202 && answer.status !== 200)) status = answer.status;
  }
  return { at: seconds(), auto, count: urls.length, url: urls[0], status, ...(via && accepted(status) ? { via } : {}) };
}

const withEntry = (row: Row, entry: IndexNowSubmission) =>
  JSON.stringify([entry, ...parse<IndexNowSubmission[]>(row.log, [])].slice(0, LOG_SIZE));

function view(site: Site, row: Row | null): IndexNow {
  if (!row?.enabled) return { enabled: false, blocked: "", key_url: "", log: [] };
  return {
    enabled: true,
    blocked: "",
    key: row.key,
    key_url: keyUrl(new URL(site.url).origin, row.key),
    log: parse<IndexNowSubmission[]>(row.log, []),
  };
}

/** A static site's instant indexing: whether it is on, its key file and what was sent lately. */
export async function staticIndexNow(env: Env, site: Site): Promise<IndexNow> {
  const row = await load(env, site.id);
  const data = view(site, row);
  return row?.enabled ? { ...data, live: await checkKeyFile(site.url, row.key) } : data;
}

/** Switch it on or off. The key is made once and kept, so the file on the site still works when it is switched back on. */
export async function switchStaticIndexNow(env: Env, site: Site, enabled: boolean): Promise<IndexNow> {
  if (enabled) {
    const key = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    // Changes made while it was off are not sent, so the page list starts again.
    await env.DB.prepare(
      `INSERT INTO static_indexnow (site_id, key) VALUES (?, ?)
       ON CONFLICT (site_id) DO UPDATE SET enabled = 1, pages = NULL, checked_at = NULL`,
    )
      .bind(site.id, key)
      .run();
  } else {
    await env.DB.prepare("UPDATE static_indexnow SET enabled = 0, pages = NULL WHERE site_id = ?").bind(site.id).run();
  }
  return staticIndexNow(env, site);
}

/** Submit the named addresses, or every page in the sitemap, now. */
export async function submitStaticIndexNow(env: Env, site: Site, submit: IndexNowSubmit): Promise<IndexNow> {
  const row = await load(env, site.id);
  if (!row?.enabled) throw new SeoError("Switch on instant indexing for this site first.", 409);
  const all = "all" in submit;
  let urls: string[];
  if (all) {
    if (row.all_at && seconds() - row.all_at < ALL_GAP) {
      throw new SeoError(
        "All pages were submitted a moment ago. Wait 10 minutes before doing it again, or search engines may ignore the site.",
        429,
      );
    }
    const sitemap = await readSitemap(site.url);
    urls = sitemap.items.flatMap((page) => ownAddress(page.url, site.url) ?? []);
    if (!urls.length) throw new SeoError("KontrolWP found no pages in a sitemap on this site, so enter the addresses instead.", 400);
  } else {
    urls = submit.urls.map((value) => {
      const url = ownAddress(value, site.url);
      if (!url) throw new SeoError(`"${value.slice(0, 200)}" is not an address on this site.`, 400);
      return url;
    });
  }
  const live = await checkKeyFile(site.url, row.key);
  if (!live.ok) throw new SeoError(`Search engines need the key file first. ${live.detail}`, 409);

  const entry = await send(row.key, [...new Set(urls)], false);
  const log = withEntry(row, entry);
  await env.DB.prepare("UPDATE static_indexnow SET log = ?, all_at = ? WHERE site_id = ?")
    .bind(log, all && accepted(entry.status) ? entry.at : row.all_at, site.id)
    .run();
  return { ...view(site, { ...row, log }), live };
}

/**
 * Addresses that appeared, changed or went between two reads of a sitemap.
 * Some generators stamp every page with the time of the build or of the
 * request, so when every page looks changed the dates say nothing and only
 * new and removed pages count.
 */
export function sitemapChanges(before: Pages, after: Pages, complete = true): string[] {
  const kept = Object.keys(after).filter((url) => url in before);
  // Nothing in common means the site moved to another address, not that every page changed.
  if (!kept.length && Object.keys(before).length) return [];
  const added = Object.keys(after).filter((url) => !(url in before));
  const removed = complete ? Object.keys(before).filter((url) => !(url in after)) : [];
  const changed = kept.filter((url) => after[url] && after[url] !== before[url]);
  return [...added, ...(changed.length > 1 && changed.length === kept.length ? [] : changed), ...removed];
}

/**
 * Compare a site's sitemap with the last one and tell search engines what is
 * different. The first read only remembers the pages. Changes wait while the
 * key file is missing, the sitemap cannot be read in full, or IndexNow is not
 * taking submissions.
 */
export async function checkStaticIndexNow(env: Env, site: Site): Promise<void> {
  const row = await load(env, site.id);
  if (!row?.enabled) return;
  await env.DB.prepare("UPDATE static_indexnow SET checked_at = ? WHERE site_id = ?").bind(seconds(), site.id).run();

  const sitemap = await readSitemap(site.url);
  if (sitemap.error || sitemap.partial) return;
  const pages: Pages = {};
  for (const page of sitemap.items) {
    const url = ownAddress(page.url, site.url);
    if (url) pages[url] = page.lastmod ?? "";
  }
  const next = JSON.stringify(pages);
  if (next === row.pages || next.length > MAX_STORED) return;

  const changes = row.pages === null ? [] : sitemapChanges(parse<Pages>(row.pages, {}), pages, !sitemap.truncated);
  let log = row.log;
  if (changes.length) {
    if (!(await checkKeyFile(site.url, row.key)).ok) return;
    const entry = await send(row.key, changes, true);
    log = withEntry(row, entry);
    if (busy(entry.status)) {
      await env.DB.prepare("UPDATE static_indexnow SET log = ? WHERE site_id = ?").bind(log, site.id).run();
      return;
    }
  }
  await env.DB.prepare("UPDATE static_indexnow SET pages = ?, log = ? WHERE site_id = ? AND enabled = 1").bind(next, log, site.id).run();
}

/** From the cron: look for changes on static sites not read in the last hour. */
export async function runScheduledIndexNow(env: Env, now = seconds()): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT sites.id, sites.url FROM static_indexnow i JOIN sites ON sites.id = i.site_id
     WHERE i.enabled = 1 AND sites.kind = 'static' AND sites.status != 'error' AND (i.checked_at IS NULL OR i.checked_at <= ?)
     ORDER BY i.checked_at IS NOT NULL, i.checked_at
     LIMIT ?`,
  )
    .bind(now - CHECK_GAP, CHECKS_PER_RUN)
    .all<{ id: number; url: string }>();
  for (const site of results) {
    try {
      await checkStaticIndexNow(env, site);
    } catch (error) {
      console.error("indexnow", site.id, error);
    }
  }
  return results.length;
}
