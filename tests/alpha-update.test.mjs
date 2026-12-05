import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createContext, runInContext} from "node:vm";

test("the PWA installs fresh release files and still serves its offline copy", async () => {
  const script = await readFile(new URL("../sw.js", import.meta.url), "utf8");
  const version = await readFile(new URL("../alpha-version.js", import.meta.url), "utf8").catch(() => "");
  const scope = "https://example.test/YUTORI-alpha/";
  const handlers = new Map();
  const operations = [];
  const requests = [];
  const cacheNames = [];
  let online = true;

  const context = createContext({
    Request, Response, URL,
    self: {
      registration: {scope},
      addEventListener(type, callback) { handlers.set(type, callback); },
      skipWaiting() {},
    },
    importScripts(path) {
      assert.equal(path, "./alpha-version.js");
      runInContext(version, context);
    },
    caches: {
      async open(name) {
        cacheNames.push(name);
        return {
          async addAll(files) { operations.push(...files); },
          async match(request) {
            if (request === "./index.html" || request.url === scope + "alpha-return.mjs") {
              return new Response("offline release");
            }
          },
        };
      },
    },
    async fetch(request, options) {
      requests.push([request, options]);
      if (!online) throw Error("offline");
      return new Response("new release");
    },
  });
  runInContext(script, context);
  let installed;
  handlers.get("install")({waitUntil(result) { installed = result; }});
  await installed;
  assert.ok(cacheNames[0].startsWith("yutori-alpha-v"));
  assert.equal(cacheNames[0], "yutori-alpha-" + context.YUTORI_ALPHA_VERSION);
  assert.ok(operations.length > 20);
  assert.ok(operations.every(request => request.cache === "reload" && request.url.startsWith(scope)));
  assert.ok(operations.some(request => request.url.endsWith("/alpha-version.js")));

  async function load(path, mode) {
    const request = {url:scope + path, method:"GET", mode};
    let response;
    handlers.get("fetch")({request, respondWith(result) { response = result; }});
    return (await response).text();
  }
  assert.equal(await load("", "navigate"), "new release");
  assert.equal(await load("alpha-return.mjs", "cors"), "new release");
  assert.deepEqual(requests.map(([, options]) => options?.cache), ["no-cache", "no-cache"]);

  online = false;
  assert.equal(await load("", "navigate"), "offline release");
  assert.equal(await load("alpha-return.mjs", "cors"), "offline release");
});
