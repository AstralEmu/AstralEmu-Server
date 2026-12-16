"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const {
  makeDocument,
  makeObserver,
  makeIntervals,
  makeFetch,
  runScript,
  flush,
} = require("./support");

const SCRIPT = path.join(
  __dirname,
  "..",
  "..",
  "docker",
  "nginx",
  "steam-button.js",
);
const MAP_URL = "/_astralemu/steam-map.json";

function harness(options = {}) {
  const {
    pathname = "/",
    readyState = "complete",
    withBody = true,
    routes = {},
  } = options;
  const { document, body } = makeDocument({ readyState, withBody });
  const { fetch, calls } = makeFetch(routes);
  const { setInterval, callbacks } = makeIntervals();
  const { FakeMutationObserver } = makeObserver();
  const opened = [];
  const window = {
    location: { pathname },
    open: (url, target) => opened.push({ url, target }),
  };
  runScript(SCRIPT, {
    window,
    document,
    fetch,
    setInterval,
    MutationObserver: FakeMutationObserver,
    console: { log() {} },
  });
  return { document, body, calls, callbacks, opened, window };
}

function routesFor() {
  return {
    [MAP_URL]: {
      body: {
        "switch/Game.nsp": 123,
        "switch/Other.nsp": 124,
        5: 999,
      },
    },
    "/api/roms/5": {
      body: {
        id: 5,
        platform_fs_slug: "switch",
        fs_name: "Library/Game.nsp",
      },
    },
    "/api/roms/6": {
      body: {
        id: 6,
        platform_fs_slug: "switch",
        fs_name: "Library/Other.nsp",
      },
    },
  };
}

test("adds the button on a game page and follows navigation", async () => {
  const page = harness({ pathname: "/rom/5", routes: routesFor() });
  await flush();
  assert.deepEqual(
    page.calls.map((call) => call.url),
    [MAP_URL, "/api/roms/5"],
  );
  assert.deepEqual(page.calls[0].options, { credentials: "same-origin" });
  const link = page.document.querySelector("[data-astralemu-steam]");
  assert.ok(link);
  assert.equal(link.href, "steam://rungameid/528280977408");
  assert.equal(link.textContent, "Open in Steam");
  assert.equal(link.dataset.astralemuRom, "5");
  assert.equal(link.attributes["data-astralemu-steam"], "123");
  assert.match(link.style.cssText, /^position:fixed;right:24px;bottom:24px;/);

  page.callbacks[0]();
  await flush();
  assert.equal(page.calls.length, 2);
  assert.equal(page.document.querySelector("[data-astralemu-steam]"), link);

  page.window.location.pathname = "/rom/6";
  page.callbacks[0]();
  await flush();
  assert.deepEqual(
    page.calls.map((call) => call.url),
    [MAP_URL, "/api/roms/5", "/api/roms/6"],
  );
  const moved = page.document.querySelector("[data-astralemu-steam]");
  assert.notEqual(moved, link);
  assert.equal(moved.dataset.astralemuRom, "6");
  assert.equal(moved.href, "steam://rungameid/532575944704");
  assert.equal(link.parentNode, null);

  page.window.location.pathname = "/";
  page.callbacks[0]();
  await flush();
  assert.equal(page.document.querySelector("[data-astralemu-steam]"), null);
  assert.equal(page.calls.length, 3);
});

test("waits for the document and keeps a same-rom button", async () => {
  const page = harness({
    pathname: "/rom/5",
    readyState: "loading",
    routes: routesFor(),
  });
  assert.equal(page.callbacks.length, 0);
  page.document.dispatch("DOMContentLoaded");
  await flush();
  const link = page.document.querySelector("[data-astralemu-steam]");
  assert.ok(link);
  assert.equal(page.calls.length, 2);
  assert.equal(page.callbacks.length, 1);

  page.document.dispatch("DOMContentLoaded");
  await flush();
  assert.equal(page.calls.length, 2);
  assert.equal(page.document.querySelector("[data-astralemu-steam]"), link);
  assert.equal(page.callbacks.length, 2);
});

test("hides the button when the map is not available", async () => {
  const page = harness({
    pathname: "/rom/5",
    routes: {
      [MAP_URL]: { ok: false },
      "/api/roms/5": { body: { id: 5 } },
    },
  });
  await flush();
  assert.equal(page.calls.length, 2);
  assert.equal(page.document.querySelector("[data-astralemu-steam]"), null);
});

test("hides the button when the map request fails", async () => {
  const page = harness({
    pathname: "/rom/5",
    routes: {
      [MAP_URL]: { reject: new Error("map down") },
      "/api/roms/5": { body: { id: 5 } },
    },
  });
  await flush();
  assert.equal(page.document.querySelector("[data-astralemu-steam]"), null);
});

test("hides the button when the rom response is an error", async () => {
  const page = harness({
    pathname: "/rom/5",
    routes: {
      [MAP_URL]: { body: {} },
      "/api/roms/5": { ok: false },
    },
  });
  await flush();
  assert.equal(page.document.querySelector("[data-astralemu-steam]"), null);
});

test("hides the button when the rom request fails", async () => {
  const page = harness({
    pathname: "/rom/5",
    routes: {
      [MAP_URL]: { body: {} },
      "/api/roms/5": { reject: new Error("api down") },
    },
  });
  await flush();
  assert.equal(page.document.querySelector("[data-astralemu-steam]"), null);
});

const FALLBACKS = [
  [
    "the platform and file name",
    { id: 1, platform_fs_slug: "switch", fs_name: "a/Game.nsp" },
    { "switch/Game.nsp": 11 },
    "47244640256",
  ],
  [
    "the platform slug",
    { id: 2, platform_fs_slug: "", platform_slug: "snes", fs_name: "Game.sfc" },
    { "snes/Game.sfc": 22 },
    "94489280512",
  ],
  [
    "the bare file name",
    { id: 3, fs_name: "/Game.nsp" },
    { "Game.nsp": 33 },
    "141733920768",
  ],
  ["the rom id", { id: 4 }, { 4: 44 }, "188978561024"],
];

for (const [name, rom, map, expected] of FALLBACKS) {
  test(`finds the app id from ${name}`, async () => {
    const page = harness({
      pathname: "/rom/" + rom.id,
      routes: {
        [MAP_URL]: { body: map },
        ["/api/roms/" + rom.id]: { body: rom },
      },
    });
    await flush();
    const link = page.document.querySelector("[data-astralemu-steam]");
    assert.ok(link);
    assert.equal(link.href, "steam://rungameid/" + expected);
  });
}

test("leaves pages without a rom alone", async () => {
  const page = harness({
    pathname: "/access/",
    readyState: "loading",
    routes: { [MAP_URL]: { body: {} } },
  });
  page.document.dispatch("DOMContentLoaded");
  await flush();
  assert.equal(page.calls.length, 0);
  const stray = page.document.createElement("a");
  stray.setAttribute("data-astralemu-steam", "7");
  page.document.body.appendChild(stray);
  page.document.dispatch("DOMContentLoaded");
  await flush();
  assert.equal(page.document.querySelector("[data-astralemu-steam]"), null);
  assert.equal(page.calls.length, 0);
});
