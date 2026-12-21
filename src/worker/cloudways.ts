import type { CloudwaysApp, CloudwaysFeatures, CloudwaysOperation, CloudwaysSettings } from "../shared/types.ts";
import { CLOUDWAYS_FEATURES_DEFAULT } from "../shared/types.ts";
import { decryptSetting, encryptSetting } from "./sites/secrets.ts";
import { bareHost } from "./umami.ts";

/**
 * Cloudways' API v2 (https://developers.cloudways.com/docs), with an access
 * token from its API Integration page sent as a bearer token: which servers
 * and applications the account has, and what can be done to one application.
 * Nearly everything runs in the background on Cloudways, as an operation that is
 * asked after until it ends.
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
    env.DB.prepare("UPDATE sites SET cloudways_app_id = NULL, cloudways_restored_at = NULL, cloudways_restore_operation = NULL WHERE cloudways_app_id IS NOT NULL OR cloudways_restored_at IS NOT NULL"),
  ]);
}

/** Cloudways' reason for refusing, when it gives one in words. */
function reason(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const { message, error_description, error, ...rest } = body as Record<string, unknown>;
  // A refused field answers as { field: ["what is wrong"] }, sometimes under "errors".
  const fields = Object.values((rest.errors as object | undefined) ?? rest).filter(Array.isArray).flat();
  const found = [...fields, message, error_description, error].find((value) => typeof value === "string" && value);
  return typeof found === "string" ? found.trim().replace(/\.$/, "").slice(0, 300) : "";
}

async function call(
  token: string,
  method: "GET" | "POST",
  path: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const query = method === "GET" && Object.keys(params).length ? `?${new URLSearchParams(params as Record<string, string>)}` : "";
  // Lists and switches need JSON; everything else goes as the form Cloudways' own examples send.
  const json = Object.values(params).some((value) => typeof value !== "string");
  let res: Response;
  try {
    res = await fetch(`${API}${path}${query}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(method === "POST" && json ? { "Content-Type": "application/json" } : {}),
      },
      body: method !== "POST" ? undefined : json ? JSON.stringify(params) : new URLSearchParams(params as Record<string, string>),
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
    throw new CloudwaysError(`The Cloudways access token is not allowed to use ${method} ${path.replace(/^(\/operation)\/.*/, "$1")}.`, 400);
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

const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);

/** Cloudways sends some objects as JSON text. */
function unwrap(value: unknown): unknown {
  if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function readCertificate(value: unknown): CloudwaysApp["certificate"] {
  const found = unwrap(value);
  if (!found || typeof found !== "object" || Array.isArray(found)) return null;
  const { ssl_email, ssl_domains, wild_card, type } = found as Record<string, unknown>;
  const domains = texts(unwrap(ssl_domains));
  if (!domains.length) return null;
  return {
    email: text(ssl_email),
    domains,
    wildcard: wild_card === true || type === "wildcard" || domains.some((domain) => domain.startsWith("*.")),
  };
}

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
        primary: text(app.cname),
        aliases: texts(app.aliases),
        domains: [...new Set(texts([app.cname, ...texts(app.aliases), app.app_fqdn]))],
        certificate: readCertificate(app.lets_encrypt),
        server: {
          id: text(server.id),
          name: text(server.label),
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

/** What can be done to an application, and where. */
const ACTIONS = {
  cache: ["POST", "/app/cache/purge"],
  backup: ["POST", "/app/manage/takeBackup"],
  restore_points: ["GET", "/app/manage/backup"],
  restore: ["POST", "/app/manage/restore"],
  undo_restore: ["POST", "/app/manage/rollback"],
  primary_domain: ["POST", "/app/manage/cname"],
  aliases: ["POST", "/app/manage/aliases"],
  install_certificate: ["POST", "/security/lets_encrypt_install"],
  renew_certificate: ["POST", "/security/lets_encrypt_manual_renew"],
} as const;

/** Start something on an application. Resolves to the operation to ask after, or null if there is none. */
export async function startCloudwaysAction(
  token: string,
  action: keyof typeof ACTIONS,
  app: CloudwaysApp,
  params: Record<string, unknown> = {},
): Promise<string | null> {
  const [method, path] = ACTIONS[action];
  const body = await call(token, method, path, { server_id: app.server.id, app_id: app.id, ...params });
  return text(body.operation_id) || null;
}

/** An operation id may hold letters and dashes, not only digits. `is_completed` is "0" while an operation runs and "1" once it worked, or a boolean; anything else is a failure. */
export function operationState(value: unknown): CloudwaysOperation["state"] {
  const flag = String(value).toLowerCase();
  if (flag === "1" || flag === "true") return "done";
  return flag === "0" || flag === "false" ? "running" : "failed";
}

/** How long Cloudways keeps the copy it makes of a site before restoring it. */
const UNDO_SECONDS = 24 * 60 * 60;

export const canUndoRestore = (restoredAt: number | null, now = Date.now() / 1000): boolean =>
  restoredAt !== null && now - restoredAt < UNDO_SECONDS;

/** Remember that a site was restored, so that the restore can be undone. */
export async function noteRestore(db: D1Database, siteId: number, operation: string | null): Promise<void> {
  await db
    .prepare("UPDATE sites SET cloudways_restored_at = ?, cloudways_restore_operation = ? WHERE id = ?")
    .bind(Math.floor(Date.now() / 1000), operation && `restore:${operation}`, siteId)
    .run();
}

/** Follow an undo, which leaves nothing to undo once it is done, or at once when there is no operation to follow. */
export async function noteUndo(db: D1Database, siteId: number, operation: string | null): Promise<void> {
  await db
    .prepare(
      operation
        ? "UPDATE sites SET cloudways_restore_operation = ? WHERE id = ?"
        : "UPDATE sites SET cloudways_restored_at = ? WHERE id = ?",
    )
    .bind(operation && `undo:${operation}`, siteId)
    .run();
}

/** Forget a restore once its operation failed or its undo is done. */
export async function settleRestore(db: D1Database, id: string, state: CloudwaysOperation["state"]): Promise<void> {
  if (state === "running") return;
  await db
    .prepare(
      "UPDATE sites SET cloudways_restored_at = NULL, cloudways_restore_operation = NULL WHERE cloudways_restore_operation = ?",
    )
    .bind(`${state === "failed" ? "restore" : "undo"}:${id}`)
    .run();
}

/** The list under `backup_dates`, wherever the operation holds it: directly, or inside its JSON `parameters`. */
function findBackupDates(value: unknown, depth = 0): string[] | null {
  const found = unwrap(value);
  if (!found || typeof found !== "object" || depth > 4) return null;
  if (!Array.isArray(found) && "backup_dates" in found) {
    const dates = unwrap(found.backup_dates);
    return dates && typeof dates === "object" ? texts(Object.values(dates)) : [];
  }
  for (const child of Object.values(found)) {
    const dates = findBackupDates(child, depth + 1);
    if (dates) return dates;
  }
  return null;
}

export async function readCloudwaysOperation(token: string, id: string): Promise<CloudwaysOperation> {
  const body = await call(token, "GET", `/operation/${encodeURIComponent(id)}`);
  const operation = (body.operation ?? body) as Record<string, unknown>;
  const points = findBackupDates(operation);
  return {
    state: operationState(operation.is_completed),
    message: text(operation.message) || text(operation.status),
    ...(points ? { restore_points: points } : {}),
  };
}
