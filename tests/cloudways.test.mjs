import assert from "node:assert/strict";
import test from "node:test";
import {
  canUndoRestore,
  CloudwaysError,
  cloudwaysSettings,
  deleteCloudways,
  findApp,
  listCloudwaysApps,
  loadCloudways,
  noteRestore,
  noteUndo,
  operationState,
  readCloudwaysOperation,
  saveCloudwaysFeatures,
  saveCloudwaysToken,
  settleRestore,
  startCloudwaysAction,
} from "../src/worker/cloudways.ts";
import { applyMigrations } from "../src/worker/db/migrate.ts";
import { fakeD1, migrations } from "./helpers/d1.mjs";

const ALL = { cache: true, backups: true, restore: true, domains: true, certificates: true };

/** The shape GET /server answers with, passwords included. */
const SERVERS = {
  status: true,
  servers: [
    {
      id: "50482", label: "Main", status: "running", cloud: "do", region: "nyc3", instance_type: "2GB",
      public_ip: "203.0.113.5", master_user: "master_x", master_password: "SECRET-master",
      apps: [
        {
          id: "101", label: "Shop", application: "woocommerce", app_version: "10.1", app_fqdn: "shop-1.cloudwaysapps.com",
          cname: "www.shop.example.com", aliases: ["store.example.com"], app_password: "SECRET-app",
          sys_password: "SECRET-sys", mysql_password: "SECRET-db", lets_encrypt: { ssl_email: "me@example.com", ssl_domains: ["www.shop.example.com"], ssl_key: "SECRET-key" },
        },
        {
          id: 102, label: "Blog", application: "wordpress", app_version: "7.0", app_fqdn: "blog-2.cloudwaysapps.com",
          cname: "", aliases: [], mysql_password: "SECRET-db2",
        },
      ],
    },
    { id: "50483", label: "Empty", status: "stopped" },
  ],
};

function stubFetch(status, body) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return calls;
}

test("applications are listed with the token in a header, and no password gets through", async () => {
  const calls = stubFetch(200, SERVERS);
  const apps = await listCloudwaysApps("tok-1");
  assert.equal(calls[0].url, "https://api.cloudways.com/api/v2/server");
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok-1");
  assert.deepEqual(apps.map((app) => [app.id, app.name]), [["102", "Blog"], ["101", "Shop"]]);
  assert.deepEqual(apps[1].domains, ["www.shop.example.com", "store.example.com", "shop-1.cloudwaysapps.com"]);
  assert.equal(apps[1].server.ip, "203.0.113.5");
  assert.doesNotMatch(JSON.stringify(apps), /SECRET|master_x/);
});

test("a site matches its application by any of its domains, unless one is chosen", async () => {
  stubFetch(200, SERVERS);
  const apps = await listCloudwaysApps("t");
  assert.equal(findApp(apps, "https://shop.example.com", null)?.id, "101");
  assert.equal(findApp(apps, "https://www.store.example.com/", null)?.id, "101");
  assert.equal(findApp(apps, "https://blog-2.cloudwaysapps.com", null)?.id, "102");
  assert.equal(findApp(apps, "https://example.com", null), null);
  assert.equal(findApp(apps, "https://shop.example.com", "102")?.id, "102");
  // A chosen application that is gone is not swapped for another one.
  assert.equal(findApp(apps, "https://shop.example.com", "999"), null);
});

test("clearing the cache and backing up name the server and application, and return the operation", async () => {
  stubFetch(200, SERVERS);
  const app = (await listCloudwaysApps("t"))[1];
  const calls = stubFetch(200, { status: true, operation_id: 596283 });
  assert.equal(await startCloudwaysAction("t", "cache", app), "596283");
  assert.equal(await startCloudwaysAction("t", "backup", app), "596283");
  assert.deepEqual(calls.map((call) => call.url.replace("https://api.cloudways.com/api/v2", "")), ["/app/cache/purge", "/app/manage/takeBackup"]);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(String(calls[0].init.body), "server_id=50482&app_id=101");
  stubFetch(200, { status: true });
  assert.equal(await startCloudwaysAction("t", "cache", app), null);
});

test("lists go as JSON, a read keeps its parameters in the query, and the certificate is read without its key", async () => {
  stubFetch(200, SERVERS);
  const [blog, shop] = await listCloudwaysApps("t");
  assert.equal(blog.certificate, null);
  assert.deepEqual(shop.certificate, { email: "me@example.com", domains: ["www.shop.example.com"], wildcard: false });
  const calls = stubFetch(200, { operation_id: "a-1" });
  await startCloudwaysAction("t", "aliases", shop, { aliases: [] });
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), { server_id: "50482", app_id: "101", aliases: [] });
  assert.equal(await startCloudwaysAction("t", "restore_points", shop), "a-1");
  assert.equal(calls[1].init.method, "GET");
  assert.equal(calls[1].init.body, undefined);
  assert.equal(calls[1].url, "https://api.cloudways.com/api/v2/app/manage/backup?server_id=50482&app_id=101");
});

test("restore points are found directly or inside the operation's JSON parameters", async () => {
  const dates = ["2026-12-20 03:00", "2026-12-21 03:00"];
  for (const operation of [
    { is_completed: "1", backup_dates: dates },
    { is_completed: "1", parameters: JSON.stringify({ backup_dates: dates, local_backup_exists: false }) },
    { is_completed: "1", parameters: { result: { backup_dates: { 0: dates[0], 1: dates[1] } } } },
  ]) {
    stubFetch(200, { operation });
    assert.deepEqual((await readCloudwaysOperation("t", "1")).restore_points, dates);
  }
  stubFetch(200, { operation: { is_completed: "1" } });
  assert.equal("restore_points" in (await readCloudwaysOperation("t", "1")), false);
});

test("an operation is running, done or failed", async () => {
  for (const [value, state] of [["0", "running"], [0, "running"], [false, "running"], ["1", "done"], [true, "done"], ["-1", "failed"], [undefined, "failed"]]) {
    assert.equal(operationState(value), state, String(value));
  }
  stubFetch(200, { operation: { id: "596283", is_completed: "0", status: "Process is initiated", message: "" } });
  assert.deepEqual(await readCloudwaysOperation("t", "596283"), { state: "running", message: "Process is initiated" });
  const calls = stubFetch(200, { operation: { is_completed: true } });
  await readCloudwaysOperation("t", "9b1d-4e7f");
  assert.equal(calls[0].url, "https://api.cloudways.com/api/v2/operation/9b1d-4e7f");
});

test("failures say what to do and never repeat the token", async () => {
  for (const [status, body, expected] of [
    [401, {}, /expired or been revoked/],
    [403, {}, /not allowed to use GET \/server/],
    [429, {}, /rate limiting/],
    [422, { message: "Another operation is running." }, /422: Another operation is running\.$/],
    [422, { status: "error", message: "Invalid data", aliases: ["The aliases are taken."] }, /422: The aliases are taken\.$/],
    [502, "<html>", /answered 502/],
    [200, "<html>", /answered 200/],
  ]) {
    stubFetch(status, body);
    await assert.rejects(listCloudwaysApps("tok-secret"), (error) => {
      assert.ok(error instanceof CloudwaysError);
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /tok-secret/);
      return true;
    });
  }
});

test("the token is stored encrypted, a new one keeps the features, and turning off deletes everything", async () => {
  const db = fakeD1();
  await applyMigrations(db, migrations);
  const env = { DB: db, SITE_SECRETS_KEY: "cHJlc3Nlci1sb2NhbC1kZXZlbG9wbWVudC1rZXktMzI" };
  assert.equal(await loadCloudways(env), null);
  assert.equal(await saveCloudwaysFeatures(env, { cache: false }), false);
  await saveCloudwaysToken(env, "tok-1");
  assert.doesNotMatch(db.sqlite.prepare("SELECT value FROM settings WHERE name = 'cloudways'").get().value, /tok-1/);
  assert.equal(await saveCloudwaysFeatures(env, { backups: false }), true);
  await saveCloudwaysToken(env, "tok-2");
  assert.deepEqual(await loadCloudways(env), { token: "tok-2", features: { ...ALL, backups: false } });
  assert.deepEqual(await cloudwaysSettings(env), { configured: true, features: { ...ALL, backups: false } });

  db.sqlite.exec("INSERT INTO sites (id, name, url, secret, cloudways_app_id) VALUES (1, 'Shop', 'https://shop.example.com', '', '101')");
  await deleteCloudways(env);
  assert.deepEqual(await cloudwaysSettings(env), { configured: false, features: ALL });
  assert.equal(db.sqlite.prepare("SELECT cloudways_app_id FROM sites").get().cloudways_app_id, null);
});

test("a restore can be undone for 24 hours, unless it failed or was undone", async () => {
  assert.equal(canUndoRestore(null), false);
  assert.equal(canUndoRestore(1000, 1000 + 86_399), true);
  assert.equal(canUndoRestore(1000, 1000 + 86_400), false);

  const db = fakeD1();
  await applyMigrations(db, migrations);
  db.sqlite.exec("INSERT INTO sites (id, name, url, secret) VALUES (1, 'Shop', 'https://shop.example.com', '')");
  const canUndo = () => canUndoRestore(db.sqlite.prepare("SELECT cloudways_restored_at AS at FROM sites").get().at);

  await noteRestore(db, 1, "a-1");
  await settleRestore(db, "a-1", "running");
  await settleRestore(db, "a-1", "done");
  assert.equal(canUndo(), true);
  await settleRestore(db, "a-1", "failed");
  assert.equal(canUndo(), false);

  await noteRestore(db, 1, "a-2");
  await noteUndo(db, 1, "b-1");
  await settleRestore(db, "b-1", "failed");
  assert.equal(canUndo(), true);
  await settleRestore(db, "b-1", "done");
  assert.equal(canUndo(), false);

  await noteRestore(db, 1, null);
  assert.equal(canUndo(), true);
  await noteUndo(db, 1, null);
  assert.equal(canUndo(), false);
});
