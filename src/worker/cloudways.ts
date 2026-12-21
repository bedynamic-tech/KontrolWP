import type { CloudwaysApp, CloudwaysFeatures, CloudwaysOperation, CloudwaysSettings } from "../shared/types.ts";
import { CLOUDWAYS_FEATURES_DEFAULT } from "../shared/types.ts";
import { decryptSetting, encryptSetting } from "./sites/secrets.ts";
import { bareHost } from "./umami.ts";

/**
 * Cloudways' API v2 (https://developers.cloudways.com/docs), with an access
 * token from its API Integration page sent as a bearer token: which servers
 * and applications the account has, clearing an application's cache and backing
 * it up. The last two run in the background on Cloudways, as an operation that
 * is asked after until it ends.
 *
 * `GET /server` answers with every server's and application's passwords.
 * `readApps` copies only the named fields, so none of them leaves this file.
 */

const API = "https://api.cloudways.com/api/v2";
const SETTING = "cloudways";
const TIMEOUT_MS = 20_000;

export class CloudwaysError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

export interface CloudwaysConfig {
  token: string;
  features: CloudwaysFeatures;
}

interface Stored {
  token: string;
  features?: Partial<CloudwaysFeatures>;
}

async function readStored(env: Env): Promise<Stored | null> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE name = ?").bind(SETTING).first<{ value: string }>();
  return row ? (JSON.parse(row.value) as Stored) : null;
}

async function writeStored(env: Env, stored: Stored): Promise<void> {
  await env.DB.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)")
    .bind(SETTING, JSON.stringify(stored))
    .run();
}

const withDefaults = (features?: Partial<CloudwaysFeatures>): CloudwaysFeatures => ({
  ...CLOUDWAYS_FEATURES_DEFAULT,
  ...features,
});

/** The saved access token and features, or null when no token is saved. */
export async function loadCloudways(env: Env): Promise<CloudwaysConfig | null> {
  const stored = await readStored(env);
  if (!stored) return null;
  return {
    token: await decryptSetting(env.SITE_SECRETS_KEY, SETTING, stored.token),
    features: withDefaults(stored.features),
  };
}

/** What the Integrations page shows; never the token. */
export async function cloudwaysSettings(env: Env): Promise<CloudwaysSettings> {
  const stored = await readStored(env);
  return { configured: !!stored, features: withDefaults(stored?.features) };
}

/** Save a new token, keeping which features are switched on. */
export async function saveCloudwaysToken(env: Env, token: string): Promise<void> {
  const stored = await readStored(env);
  await writeStored(env, {
    token: await encryptSetting(env.SITE_SECRETS_KEY, SETTING, token),
    features: withDefaults(stored?.features),
  });
}

/** Switch features on or off. False when no token is saved. */
export async function saveCloudwaysFeatures(env: Env, features: Partial<CloudwaysFeatures>): Promise<boolean> {
  const stored = await readStored(env);
  if (!stored) return false;
  await writeStored(env, { ...stored, features: { ...withDefaults(stored.features), ...features } });
  return true;
}

/** Forget the token, the features and every site's chosen application. */
export async function deleteCloudways(env: Env): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM settings WHERE name = ?").bind(SETTING),
    env.DB.prepare("UPDATE sites SET cloudways_app_id = NULL WHERE cloudways_app_id IS NOT NULL"),
  ]);
}

/** Cloudways' reason for refusing, when it gives one in words. */
function reason(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const { message, error_description, error } = body as Record<string, unknown>;
  const found = [message, error_description, error].find((value) => typeof value === "string" && value);
  return typeof found === "string" ? found.trim().replace(/\.$/, "").slice(0, 300) : "";
}

async function call(
  token: string,
  method: "GET" | "POST",
  path: string,
  params?: Record<string, string>,
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      body: params ? new URLSearchParams(params) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const why = error instanceof Error && error.name === "TimeoutError" ? "did not answer in time" : "could not be reached";
    throw new CloudwaysError(`Cloudways ${why}.`);
  }
  const body: unknown = await res.json().catch(() => null);
  if (res.status === 401) {
    throw new CloudwaysError("Cloudways did not accept the access token. It may have expired or been revoked.", 400);
  }
  if (res.status === 403) {
    throw new CloudwaysError(`The Cloudways access token is not allowed to use ${method} ${path.replace(/\/\d+$/, "")}.`, 400);
  }
  if (res.status === 429) throw new CloudwaysError("Cloudways is rate limiting requests. Try again in a minute.");
  if (!res.ok || !body || typeof body !== "object") {
    const detail = reason(body);
    throw new CloudwaysError(`Cloudways answered ${res.status}${detail ? `: ${detail}` : ""}.`, res.status === 404 ? 404 : 502);
  }
  return body as Record<string, unknown>;
}

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim().slice(0, 300) : typeof value === "number" ? String(value) : "";
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : [];

/** The applications in a `GET /server` answer, with only the fields KontrolWP shows. */
export function readApps(body: Record<string, unknown>): CloudwaysApp[] {
  return records(body.servers).flatMap((server) =>
    records(server.apps)
      .filter((app) => text(app.id))
      .map((app) => ({
        id: text(app.id),
        name: text(app.label),
        type: text(app.application),
        version: text(app.app_version),
        domains: [
          ...new Set(
            [app.cname, ...(Array.isArray(app.aliases) ? app.aliases : []), app.app_fqdn].map(text).filter(Boolean),
          ),
        ],
        server: {
          id: text(server.id),
          name: text(server.label),
          status: text(server.status),
          provider: text(server.cloud),
          region: text(server.region),
          size: text(server.instance_type),
          ip: text(server.public_ip),
        },
      })),
  );
}

/** Every application on the account's servers, by name. */
export async function listCloudwaysApps(token: string): Promise<CloudwaysApp[]> {
  return readApps(await call(token, "GET", "/server")).sort((a, b) => a.name.localeCompare(b.name));
}

/** The application the owner chose for a site, or the one serving its domain. */
export function findApp(apps: CloudwaysApp[], siteUrl: string, chosen: string | null): CloudwaysApp | null {
  if (chosen) return apps.find((app) => app.id === chosen) ?? null;
  const host = bareHost(siteUrl);
  return apps.find((app) => app.domains.some((domain) => bareHost(domain) === host)) ?? null;
}

const ACTIONS = { cache: "/app/cache/purge", backups: "/app/manage/takeBackup" } as const;

/** Clear an application's cache or back it up. Resolves to the operation to ask after, or null if there is none. */
export async function startCloudwaysAction(
  token: string,
  action: keyof CloudwaysFeatures,
  app: CloudwaysApp,
): Promise<string | null> {
  const body = await call(token, "POST", ACTIONS[action], { server_id: app.server.id, app_id: app.id });
  return text(body.operation_id) || null;
}

/** `is_completed` is "0" while an operation runs and "1" once it worked, or a boolean; anything else is a failure. */
export function operationState(value: unknown): CloudwaysOperation["state"] {
  const flag = String(value).toLowerCase();
  if (flag === "1" || flag === "true") return "done";
  return flag === "0" || flag === "false" ? "running" : "failed";
}

export async function readCloudwaysOperation(token: string, id: string): Promise<CloudwaysOperation> {
  const body = await call(token, "GET", `/operation/${id}`);
  const operation = (body.operation ?? body) as Record<string, unknown>;
  return { state: operationState(operation.is_completed), message: text(operation.message) || text(operation.status) };
}
