import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadSystemFiles } from "./harness.mjs";

const KEY = "recap:book:ch3:ch3-recap";
const ATTEMPT = { session: "K7Q2-M9XA", at: "2026-11-20T10:00:00.000Z", overall: { score: 4 } };

// values come from the script's own realm, so compare them as JSON
const plain = (value) => JSON.parse(JSON.stringify(value));

/** synced-storage.js with a fake /api/state; `answer(url, init)` returns the response's items. */
function load(answer) {
  const requests = [];
  const page = loadSystemFiles(["synced-storage.js"], {
    globals: {
      queueMicrotask,
      document: { addEventListener() {}, body: null, documentElement: null },
      fetch: async (url, init = {}) => {
        requests.push({ url: String(url), init });
        const items = await answer(String(url), init);
        return { ok: true, status: 200, json: async () => ({ items }) };
      },
    },
  });
  const store = page.window.syncedStorage.define(KEY, {
    initial: () => ({ attempts: [], pending: null }),
    merge: (local, account) => ({ attempts: [...account.attempts, ...local.attempts], pending: null }),
    validate: (value) => value && Array.isArray(value.attempts),
  });
  return { page, store, requests };
}

const proUser = { id: "u1", accountType: "availabooks", entitlements: ["sync"] };

describe("syncedStorage refresh()", () => {
  it("pulls the account copy again, skipping the HTTP cache, and tells subscribers", async () => {
    let account = null;
    const { page, store, requests } = load(async () => ({ [KEY]: account }));
    page.window.syncedStorage.setUser(proUser);
    await store.ready;
    assert.equal(store.get().attempts.length, 0);

    // another device saved an attempt
    account = { value: { attempts: [ATTEMPT], pending: null }, updatedAt: "2026-11-20T10:00:01.000Z", etag: "e1" };
    const seen = [];
    store.subscribe((value) => seen.push(plain(value)));
    const result = await store.refresh();

    assert.equal(result.fromAccount, true);
    assert.deepEqual(plain(result.value.attempts), [ATTEMPT]);
    assert.deepEqual(seen, [{ attempts: [ATTEMPT], pending: null }]);
    const last = requests[requests.length - 1];
    assert.match(last.url, /\/api\/state\?keys=recap%3Abook%3Ach3%3Ach3-recap$/);
    assert.equal(last.init.cache, "no-store");
  });

  it("rejects when the account copy can't be reached", async () => {
    let fail = false;
    const { page, store } = load(async () => {
      if (fail) throw new Error("offline");
      return {};
    });
    page.window.syncedStorage.setUser(proUser);
    await store.ready;
    fail = true;
    await assert.rejects(store.refresh(), /couldn't reach the account copy/);
  });

  it("signed out, rereads this browser's copy without asking the app", async () => {
    const { page, store, requests } = load(async () => ({}));
    page.window.syncedStorage.setUser(null);
    await store.ready;
    // another tab on this device saved an attempt
    page.window.localStorage.setItem(KEY, JSON.stringify({ attempts: [ATTEMPT], pending: null }));

    const result = await store.refresh();
    assert.equal(result.fromAccount, false);
    assert.deepEqual(plain(result.value.attempts), [ATTEMPT]);
    assert.equal(requests.length, 0);
  });
});
