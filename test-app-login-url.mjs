import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const systemJsPath = join(dirname(fileURLToPath(import.meta.url)), "api/system.js");
const source = readFileSync(systemJsPath, "utf8");

const buildStart = source.indexOf("function buildAppLoginUrl");
const handleStart = source.indexOf("function handleLogin");
const getUrlStart = source.indexOf("\nfunction getUrl", handleStart);
assert.ok(buildStart >= 0 && handleStart > buildStart && getUrlStart > handleStart);

const buildAppLoginUrl = new Function(
  `${source.slice(buildStart, handleStart)}; return buildAppLoginUrl;`,
)();

assert.equal(
  buildAppLoginUrl(
    "https://app.availabooks.com",
    "https://availabooks.com/sql/1",
  ),
  "https://app.availabooks.com/login?next=https%3A%2F%2Favailabooks.com%2Fsql%2F1",
);

assert.equal(
  buildAppLoginUrl(
    "https://app.availabooks.com/",
    "https://availabooks.com/js/",
  ),
  "https://app.availabooks.com/login?next=https%3A%2F%2Favailabooks.com%2Fjs%2F",
);

const handleLoginSource = source.slice(handleStart, getUrlStart);
assert.match(handleLoginSource, /buildAppLoginUrl\(globals\.appUrl/);
assert.doesNotMatch(handleLoginSource, /login\.html/);

console.log("tools/api/system.js buildAppLoginUrl: ok");
