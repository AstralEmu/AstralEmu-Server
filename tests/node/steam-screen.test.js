"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { makeDocument, runScript, flush } = require("./support");

const SCRIPT = path.join(
  __dirname,
  "..",
  "..",
  "docker",
  "nginx",
  "steam-screen.js",
);

function load(options = {}) {
  const { pathname = "/steampage/", answers = {}, bridge } = options;
  const { document, body, html } = makeDocument();
  const classes = [];
  html.classList = {
    add: (name) => classes.push(name),
    remove: (name) => classes.push("-" + name),
  };
  const calls = [];
  const requested = [];
  Object.assign(document, {
    currentScript: { getAttribute: () => "Steam Big Picture" },
    fullscreenElement: null,
    exitFullscreen: () => calls.push("exit"),
  });
  html.requestFullscreen = () => calls.push("document");
  const create = document.createElement;
  document.createElement = (tag) => {
    const node = create(tag);
    node.addEventListener = (_name, handler) => {
      node.click = handler;
    };
    return node;
  };
  const opened = [];
  const errors = [];
  const window = {
    location: { pathname, replace: (url) => opened.push(url) },
    innerWidth: 1001,
    innerHeight: 600,
    devicePixelRatio: 1.5,
    setTimeout: (fn) => fn(),
    addEventListener: () => undefined,
    app: bridge && { requestFullscreen: () => calls.push("bridge") },
  };
  const fetch = (url) => {
    requested.push(url);
    const answer = answers[url];
    return Promise.resolve({
      ok: answer !== undefined,
      status: 401,
      text: () => Promise.resolve(answer),
    });
  };
  runScript(SCRIPT, {
    window,
    document,
    fetch,
    console: { error: (...args) => errors.push(args) },
  });
  return { document, body, classes, calls, requested, opened, errors, window };
}

const line = (value) => JSON.stringify(value) + "\n";
const hosts = (...list) => line({ hosts: list });
const apps = (...titles) =>
  line({ apps: titles.map((title, i) => ({ title, app_id: 7 + i })) });

test("goes straight to the gaming app at the window's pixel size", async () => {
  const page = load({
    answers: {
      "api/hosts":
        hosts(
          { host_id: 1, paired: "NotPaired" },
          { host_id: 2, paired: "Paired" },
        ) +
        line({ host_id: 3, paired: "Paired" }) +
        line({ host_id: 2, paired: "Paired" }),
      "api/apps?host_id=2": apps("Desktop"),
      "api/apps?host_id=3": apps("Desktop", "Steam Big Picture"),
    },
  });
  await flush();
  assert.deepEqual(page.requested, [
    "api/hosts",
    "api/apps?host_id=2",
    "api/apps?host_id=3",
  ]);
  assert.deepEqual(page.opened, [
    "stream.html?hostId=3&appId=8&videoSize=custom" +
      "&videoSizeCustom.width=1502&videoSizeCustom.height=900",
  ]);
  assert.equal(page.body.children.length, 0);
});

test("leaves the bridge's page when nothing can be streamed", async () => {
  const page = load({
    answers: {
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Desktop"),
    },
  });
  await flush();
  assert.deepEqual(page.opened, []);
  assert.equal(page.errors.length, 0);
});

test("reports a refused host list and stays", async () => {
  const page = load();
  await flush();
  assert.deepEqual(page.opened, []);
  assert.match(page.errors[0][1].message, /error 401/);
});

test("the stream page is bare but for a fullscreen button", () => {
  const page = load({ pathname: "/steampage/stream.html" });
  assert.deepEqual(page.classes, [
    "astralemu-pending",
    "astralemu-screen",
    "-astralemu-pending",
    "astralemu-decided",
  ]);
  assert.equal(page.requested.length, 0);
  const button = page.body.children[0];
  assert.equal(button.id, "astralemu-fullscreen");
  assert.equal(button.attributes["aria-label"], "Fullscreen");
  button.click();
  page.document.fullscreenElement = {};
  button.click();
  assert.deepEqual(page.calls, ["document", "exit"]);
});

test("the button uses the bridge's own fullscreen when there is one", () => {
  const page = load({ pathname: "/steampage/stream.html", bridge: true });
  page.body.children[0].click();
  assert.deepEqual(page.calls, ["bridge"]);
});
