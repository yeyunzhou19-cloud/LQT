import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { CLOUD_ORIGIN, STAGING_CLOUD_ORIGIN, checkoutDestination, cloudOrigin, cloudTarget, createCloudAccountClient } from "./cloud-account.mjs";

test("LINGQITU_CLOUD_STAGING=1 does not select a host", () => {
  assert.deepEqual(cloudTarget({}), { origin: CLOUD_ORIGIN, staging: false, file: "cloud-account.bin", saved: "cloud-accounts.bin", places: "account-places.json", environments: "environments.json", sync: "cloud-sync", look: "cloud-home-look.json" });
  assert.deepEqual(cloudTarget({ LINGQITU_CLOUD_STAGING: "1" }), cloudTarget({}));
  assert.equal(STAGING_CLOUD_ORIGIN, "");
  assert.equal(JSON.stringify(cloudTarget({ LINGQITU_CLOUD_STAGING: "1" })).includes("fly.dev"), false);
  for (const value of ["0", "true", "yes", " 1", "1 ", "01", "2", "", "https://evil.example.test", "https://lingqitu-cloud-staging.fly.dev"]) {
    assert.deepEqual(cloudTarget({ LINGQITU_CLOUD_STAGING: value }), cloudTarget({}), JSON.stringify(value));
  }
  assert.deepEqual(cloudTarget({ LINGQITU_CLOUD_ORIGIN: "https://evil.example.test", LINGQITU_CLOUD_STAGING_URL: "https://evil.example.test" }), cloudTarget({}), "no address is ever read from the environment");
  assert.equal(cloudTarget(undefined).origin, "");
});

test("a former staging host is refused; checkouts stay on Dodo's own pages", () => {
  assert.equal(cloudOrigin(STAGING_CLOUD_ORIGIN), "");
  for (const value of ["https://lingqitu-cloud-staging.fly.dev", "http://lingqitu-cloud-staging.fly.dev", "https://lingqitu-cloud-staging.fly.dev.evil.test", "https://evil.fly.dev"]) {
    assert.throws(() => cloudOrigin(value), /Invalid lingqitu Cloud address/, value);
  }
  const test = "https://test.checkout.dodopayments.com/session/cks_1", live = "https://checkout.dodopayments.com/session/cks_1";
  assert.equal(checkoutDestination(test, { staging: true }), test);
  assert.equal(checkoutDestination(live, { staging: true }), null, "staging never opens a live checkout");
  assert.equal(checkoutDestination(test), null, "production never opens a test checkout");
  assert.equal(checkoutDestination(live), live);
  assert.equal(checkoutDestination(`${test}#x`, { staging: true }), null);
});

test("the staging flag does not open a network client", async () => {
  const requests = [];
  const fetch = async (url) => { requests.push(url); return new Response("{}", { status: 404 }); };
  const client = createCloudAccountClient({ origin: cloudTarget({ LINGQITU_CLOUD_STAGING: "1" }).origin, fetch, deviceName: "Staging VM", platform: "linux", appVersion: "0.1.113",
    store: { read: async () => null, write: async () => {} }, openBrowser: async () => {}, setTimer: () => 1, clearTimer: () => {} });
  try {
    const started = await client.start();
    assert.equal(started.staging, undefined);
    assert.equal(requests.length, 0);
  } finally { client.close(); }
});

test("main keeps each Admin's sign-in, saved servers, Files state and Cloud name in their own files, and gives the client the chosen Admin", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(main, /function environmentsFile\(\) \{\n  return path\.join\(app\.getPath\("userData"\), cloudTarget\(process\.env\)\.environments\);/);
  assert.match(main, /stateDir: cloudTarget\(process\.env\)\.sync,/);
  assert.match(main, /lookFile\(\(\) => path\.join\(app\.getPath\("userData"\), cloudTarget\(process\.env\)\.look\), fs\)/);
  for (const name of ['"environments.json"', '"cloud-home-look.json"']) assert.equal(main.includes(name), false, `no fixed ${name}`);
  const ensure = main.slice(main.indexOf("function ensureCloudAccount() {"), main.indexOf("\n}\n", main.indexOf("function ensureCloudAccount() {")));
  assert.match(ensure, /store: cloudAccountStore\(\),/);
  assert.match(main, /const cloudAccountStore = \(\) => \(activeSignIn \?\?= createCloudAccountStore\(\{ file: path\.join\(app\.getPath\("userData"\), cloudTarget\(process\.env\)\.file\)/);
  assert.match(main, /createCloudAccountStore\(\{ file: path\.join\(app\.getPath\("userData"\), cloudTarget\(process\.env\)\.saved\)/);
  assert.match(ensure, /origin: cloudTarget\(process\.env\)\.origin,/);
  assert.equal(main.includes('"cloud-account.bin"'), false, "no second, fixed token file");
});
