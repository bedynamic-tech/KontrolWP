import { REST_NAMESPACE } from "../../shared/protocol.ts";
import { compareVersions, INDEXNOW_SUBMIT_SINCE, ROBOTS_FILE_REMOVE_SINCE, SEO_TOOLS_SINCE } from "../../shared/plugin-version.ts";
import type { IndexNow, IndexNowSubmit, SeoFileCheck, SeoTools, SeoToolsSettings, SiteSummary } from "../../shared/types.ts";
import { cachedRead, clearContentCache } from "../content-cache.ts";
import { callSite, SiteRequestError, type SiteCredentials } from "./client.ts";
import { SeoError } from "./seo.ts";

function requireSupported(site: SiteSummary, credentials: SiteCredentials | null): SiteCredentials {
  if (site.kind === "static" || !credentials)
    throw new SeoError("These tools need a WordPress site with KontrolWP Connect.", 400);
  if (!site.plugin_version || compareVersions(site.plugin_version, SEO_TOOLS_SINCE) < 0) {
    throw new SeoError(
      `These tools need KontrolWP Connect ${SEO_TOOLS_SINCE} or later. It updates automatically; select Sync now to check.`,
      400,
    );
  }
  return credentials;
}

async function call<T>(credentials: SiteCredentials, path: string, body: unknown): Promise<T> {
  try {
    return await callSite<T>(credentials, "POST", `${REST_NAMESPACE}${path}`, body);
  } catch (error) {
    if (error instanceof SiteRequestError) throw new SeoError(error.message, 502);
    throw error;
  }
}

/**
 * The site's verification codes, robots.txt and llms.txt settings. The
 * settings and previews are kept like the other modules' and cleared by a sync
 * or a save; the checks that the files are really served always run live.
 */
export async function siteSeoTools(env: Env, site: SiteSummary, credentials: SiteCredentials | null): Promise<SeoTools> {
  const creds = requireSupported(site, credentials);
  const tools = await cachedRead(env.DB, site.id, "seo", "tools", () => call<SeoTools>(creds, "/seo/tools", {}));
  return withLiveChecks(tools);
}

/** Ask the public site for a file as a visitor would, without following redirects. */
export async function probeFile(url: string): Promise<SeoFileCheck> {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      headers: { "User-Agent": "KontrolWP", Accept: "text/plain" },
      signal: AbortSignal.timeout(6000),
    });
    if (response.status >= 300 && response.status < 400) {
      const to = response.headers.get("location");
      return {
        ok: false,
        detail: `The site redirects it${to ? ` to ${to}` : ""}, so WordPress is not answering for this file. Another plugin, a cache or the web server may be intercepting it.`,
      };
    }
    const type = response.headers.get("content-type") ?? "";
    if (response.status === 200 && type.includes("text/plain")) return { ok: true, detail: "Served correctly." };
    if (response.status === 200)
      return {
        ok: false,
        detail: `The site answered with ${type || "something other than plain text"}, not the file.`,
      };
    return { ok: false, detail: `The site answered with status ${response.status}, so the file is not being served.` };
  } catch {
    return { ok: false, detail: "The dashboard could not reach the site to check." };
  }
}

/** Check the files that are switched on and saved, unless another SEO plugin is in the way. */
async function withLiveChecks(tools: SeoTools): Promise<SeoTools> {
  if (tools.conflict || !tools.urls) return tools;
  const [llms, robots] = await Promise.all([
    tools.settings.llms_mode !== "off" ? probeFile(tools.urls.llms) : undefined,
    tools.settings.robots_mode === "custom" ? probeFile(tools.urls.robots) : undefined,
  ]);
  return { ...tools, live: { ...(llms ? { llms } : {}), ...(robots ? { robots } : {}) } };
}

export async function saveSeoTools(
  env: Env,
  site: SiteSummary,
  credentials: SiteCredentials | null,
  settings: SeoToolsSettings,
): Promise<SeoTools> {
  const saved = await call<SeoTools>(requireSupported(site, credentials), "/seo/tools/save", settings);
  await clearContentCache(env.DB, site.id);
  return withLiveChecks(saved);
}

/** Delete the real robots.txt so WordPress answers; the plugin moves its rules into the custom robots.txt first. */
export async function removeRobotsFile(env: Env, site: SiteSummary, credentials: SiteCredentials | null): Promise<SeoTools> {
  const creds = requireSupported(site, credentials);
  if (compareVersions(site.plugin_version ?? "", ROBOTS_FILE_REMOVE_SINCE) < 0) {
    throw new SeoError(
      `Removing robots.txt needs KontrolWP Connect ${ROBOTS_FILE_REMOVE_SINCE} or later. It updates automatically; select Sync now to check.`,
      400,
    );
  }
  const saved = await call<SeoTools>(creds, "/seo/tools/remove-robots-file", {});
  await clearContentCache(env.DB, site.id);
  return withLiveChecks(saved);
}

function requireIndexNow(site: SiteSummary, credentials: SiteCredentials | null): SiteCredentials {
  const creds = requireSupported(site, credentials);
  if (compareVersions(site.plugin_version ?? "", INDEXNOW_SUBMIT_SINCE) < 0) {
    throw new SeoError(
      `Submitting pages needs KontrolWP Connect ${INDEXNOW_SUBMIT_SINCE} or later. It updates automatically; select Sync now to check.`,
      400,
    );
  }
  return creds;
}

/** The latest IndexNow submissions, never cached since the site adds to them itself, and whether the key file is served. */
export async function siteIndexNow(site: SiteSummary, credentials: SiteCredentials | null): Promise<IndexNow> {
  const data = await call<IndexNow>(requireIndexNow(site, credentials), "/seo/indexnow", {});
  return data.key_url ? { ...data, live: await probeFile(data.key_url) } : data;
}

/** Tell the search engines that use IndexNow about some of the site's pages, or all of them, now. */
export async function submitIndexNow(
  site: SiteSummary,
  credentials: SiteCredentials | null,
  submit: IndexNowSubmit,
): Promise<IndexNow> {
  return call<IndexNow>(requireIndexNow(site, credentials), "/seo/indexnow/submit", submit);
}
