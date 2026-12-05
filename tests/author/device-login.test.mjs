import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

const require = createRequire(import.meta.url);
const authClient = require("../../author/core/authClient.js");

/** Answers https.request calls from `routes` ("METHOD /path" -> a function returning [status, body]) and records them. */
function stubApp(routes) {
  const calls = [];
  mock.method(https, "request", (options, callback) => {
    const req = new EventEmitter();
    let body = "";
    req.write = (chunk) => { body += chunk; };
    req.setTimeout = () => req;
    req.destroy = () => {};
    req.end = (chunk) => {
      if (chunk) body += chunk;
      const key = `${options.method} ${options.path}`;
      calls.push({ key, origin: options.headers.Origin, body: body ? JSON.parse(body) : undefined, cookie: options.headers.Cookie });
      const [status, json] = routes[key] ? routes[key](calls.at(-1)) : [404, { error: "not_stubbed" }];
      const res = new EventEmitter();
      res.statusCode = status;
      res.headers = {};
      callback(res);
      res.emit("data", Buffer.from(JSON.stringify(json)));
      res.emit("end");
    };
    return req;
  });
  return calls;
}

let secrets;
let state;

beforeEach(() => {
  secrets = new Map();
  state = new Map();
  authClient.init({
    secrets: { get: async (key) => secrets.get(key), store: async (key, value) => { secrets.set(key, value); }, delete: async (key) => { secrets.delete(key); } },
    state: { get: (key) => state.get(key), update: async (key, value) => { state.set(key, value); } },
    openUrl: async () => false,
    autoSignIn: false,
  });
});

afterEach(() => mock.restoreAll());

const DEVICE = { device_code: "d".repeat(48), user_code: "ABCD-EFGH", verification_uri: "https://app.availabooks.org/cli/activate", verification_uri_complete: "https://app.availabooks.org/cli/activate?code=ABCD-EFGH", expires_in: 600, interval: 0.01 };

describe("signInWithDeviceCode", () => {
  it("shows the code, polls until it's approved, and keeps the session it gets", async () => {
    let polls = 0;
    const calls = stubApp({
      "POST /api/auth/cli/device": () => [200, DEVICE],
      "POST /api/auth/cli/device/token": () => (++polls < 3 ? [400, { error: "authorization_pending" }] : [200, { cookie: { name: "availabooks-session", value: "acct.new" } }]),
      "GET /api/auth/me": () => [200, { user: { email: "ada@example.com", firstName: "Ada", lastName: "Lovelace", accountType: "availabooks" } }],
    });
    let shown;
    const email = await authClient.signInWithDeviceCode(() => {}, { onCode: (code) => { shown = code; } });
    assert.equal(email, "ada@example.com");
    assert.deepEqual(shown, { userCode: "ABCD-EFGH", url: DEVICE.verification_uri, completeUrl: DEVICE.verification_uri_complete, expiresIn: 600 });
    assert.equal(polls, 3);
    assert.deepEqual(calls.find((call) => call.key === "POST /api/auth/cli/device/token").body, { device_code: DEVICE.device_code });
    // The app's /api/auth/* POSTs need an allowed Origin.
    assert.ok(calls.every((call) => call.origin === "http://localhost"));
    assert.equal(calls.find((call) => call.key === "GET /api/auth/me").cookie, "availabooks-session=acct.new");
    assert.deepEqual(JSON.parse(secrets.get("availabooks.session")), { name: "availabooks-session", value: "acct.new" });
  });

  it("stops when the code is denied or expires", async () => {
    stubApp({
      "POST /api/auth/cli/device": () => [200, DEVICE],
      "POST /api/auth/cli/device/token": () => [400, { error: "access_denied" }],
    });
    await assert.rejects(authClient.signInWithDeviceCode(() => {}, { onCode: () => {} }), /denied/);

    mock.restoreAll();
    stubApp({
      "POST /api/auth/cli/device": () => [200, DEVICE],
      "POST /api/auth/cli/device/token": () => [400, { error: "expired_token" }],
    });
    await assert.rejects(authClient.signInWithDeviceCode(() => {}, { onCode: () => {} }), /expired/);
    assert.equal(secrets.size, 0);
  });
});
