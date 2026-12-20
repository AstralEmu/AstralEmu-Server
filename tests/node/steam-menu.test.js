"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { FakeElement, runScript, flush } = require("./support");

const SCRIPT = path.join(
  __dirname,
  "..",
  "..",
  "docker",
  "nginx",
  "steam-menu.js",
);

function element(tag) {
  const node = new FakeElement(tag);
  const listeners = {};
  let text = "";
  Object.defineProperty(node, "textContent", {
    get: () => text,
    set: (value) => {
      text = value;
      node.children.length = 0;
    },
  });
  node.addEventListener = (name, handler) => {
    (listeners[name] = listeners[name] || []).push(handler);
  };
  node.fire = (name) => {
    const stopped = [];
    const event = { stopPropagation: () => stopped.push(name) };
    listeners[name].forEach((handler) => handler(event));
    return stopped;
  };
  node.getAttribute = (name) => node.attributes[name] ?? null;
  return node;
}

const ALL = {
  actions: [
    "pause",
    "restart",
    "screenshot",
    "fast_forward",
    "quick_save",
    "quick_load",
    "load_state",
    "save_quit",
    "exit",
  ],
  states: [{ id: 4, file_name: "a.state" }],
  rom_id: 3,
};

function load(options = {}) {
  const {
    pathname = "/steampage/stream.html",
    readyState = "complete",
    describe = ALL,
    failure = null,
    video = null,
    rotatable = null,
    stored = null,
  } = options;
  const body = element("body");
  const root = element("html");
  if (rotatable) {
    root.setAttribute("data-astralemu-rotatable", rotatable);
  }
  const media = [{ volume: 1 }];
  const state = { posts: [], listeners: {}, events: [], left: [], stored: {} };
  if (stored) {
    state.stored["astralemu-volume"] = stored;
  }
  const document = {
    readyState,
    body,
    documentElement: root,
    createElement: (tag) => {
      const node = element(tag);
      if (tag === "canvas") {
        node.getContext = () => ({ drawImage: () => {} });
        node.toBlob = (done) => done("blob");
      }
      return node;
    },
    addEventListener: (name, handler) => {
      state.listeners[name] = handler;
    },
    querySelector: () => video,
    querySelectorAll: () => media,
  };
  const window = {
    location: { pathname },
    innerWidth: 400,
    innerHeight: 800,
    localStorage: {
      getItem: (name) => state.stored[name] ?? null,
      setItem: (name, value) => {
        state.stored[name] = value;
      },
    },
    top: { location: { assign: (url) => state.left.push(url) } },
    dispatchEvent: (event) => state.events.push(event.type),
  };
  const fetch = (url, init) => {
    state.posts.push({ url, init });
    const sent = url === "/_astralemu/menu" ? JSON.parse(init.body) : {};
    const refused = failure && (failure.on || sent.action) === sent.action;
    return Promise.resolve({
      ok: !refused,
      status: 409,
      json: () =>
        Promise.resolve(
          refused ? failure.body : sent.action === "describe" ? describe : {},
        ),
    });
  };
  class CustomEvent {
    constructor(type) {
      this.type = type;
    }
  }
  window.CustomEvent = CustomEvent;
  runScript(SCRIPT, { window, document, fetch });
  const find = (id, node = body) =>
    node.id === id
      ? node
      : node.children.map((child) => find(id, child)).find(Boolean);
  const actions = () => find("astralemu-menu-actions").children;
  const button = (label) =>
    actions().find((node) => node.textContent === label);
  return { state, body, media, find, button, actions };
}

async function opened(options) {
  const page = load(options);
  page.find("astralemu-menu-button").fire("click");
  await flush();
  return page;
}

const said = (page) => page.find("astralemu-menu-message").textContent;

test("other pages of the bridge get no menu", () => {
  assert.equal(load({ pathname: "/steampage/" }).body.children.length, 0);
});

test("the menu waits for the page and keeps its events from the game", () => {
  const page = load({ readyState: "loading" });
  assert.equal(page.body.children.length, 0);
  page.state.listeners.DOMContentLoaded();
  assert.deepEqual(page.find("astralemu-menu").fire("keydown"), ["keydown"]);
});

test("the menu shows what the game can do and closes again", async () => {
  const page = await opened({
    describe: { actions: ["exit"], states: [], rom_id: null },
    rotatable: "1",
  });
  assert.equal(page.button("Pause / resume").hidden, true);
  assert.equal(page.button("Exit").hidden, false);
  assert.equal(page.button("Rotate picture").hidden, false);
  page.find("astralemu-menu-button").fire("click");
  assert.equal(page.find("astralemu-menu").hidden, true);
  page.find("astralemu-menu-button").fire("click");
  page.find("astralemu-menu-close").fire("click");
  assert.equal(page.find("astralemu-menu").hidden, true);
});

test("a command closes the menu, leaving goes to the game's page", async () => {
  const page = await opened();
  assert.equal(page.button("Rotate picture").hidden, true);
  page.button("Quick save (F2)").fire("click");
  await flush();
  assert.equal(page.find("astralemu-menu").hidden, true);
  page.button("Exit").fire("click");
  await flush();
  page.button("Save and quit").fire("click");
  await flush();
  assert.deepEqual(page.state.left, ["/rom/3", "/rom/3"]);
  const unknown = await opened({
    describe: { actions: ["exit"], states: [], rom_id: null },
  });
  unknown.button("Exit").fire("click");
  await flush();
  assert.deepEqual(unknown.state.left, ["/"]);
});

test("a refusal is shown", async () => {
  const page = await opened({
    failure: { on: "describe", body: { error: "no game is running" } },
  });
  assert.equal(said(page), "no game is running");
  const later = await opened({ failure: { on: "exit", body: {} } });
  later.button("Exit").fire("click");
  await flush();
  assert.equal(said(later), "error 409");
});

test("a saved state is listed and loaded", async () => {
  const page = await opened();
  page.button("Save states").fire("click");
  const list = page.find("astralemu-menu-states");
  assert.equal(list.hidden, false);
  list.children[0].children[0].fire("click");
  await flush();
  assert.deepEqual(JSON.parse(page.state.posts.at(-1).init.body), {
    action: "load_state",
    state_id: 4,
  });
  const none = await opened({ describe: { ...ALL, states: [] } });
  none.button("Save states").fire("click");
  assert.equal(said(none), "RomM keeps no state for this game");
});

test("the frame on screen is sent to RomM", async () => {
  const page = await opened({ video: { videoWidth: 4, videoHeight: 2 } });
  page.button("Screenshot").fire("click");
  await flush();
  assert.equal(page.state.posts.at(-1).url, "/_astralemu/screenshot");
  assert.equal(said(page), "Screenshot saved to RomM");
  const blank = await opened();
  blank.button("Screenshot").fire("click");
  assert.equal(said(blank), "No picture to capture");
});

test("rotate asks the screen script to turn", async () => {
  const page = await opened({ rotatable: "1" });
  page.button("Rotate picture").fire("click");
  assert.deepEqual(page.state.events, ["astralemu-rotate"]);
});

test("the volume is this device's own and kept", () => {
  const page = load({ stored: "40" });
  const slider = page.find("astralemu-menu-volume");
  page.state.listeners.playing();
  assert.equal(page.media[0].volume, 0.4);
  slider.value = "70";
  slider.fire("input");
  assert.equal(page.media[0].volume, 0.7);
  assert.equal(page.state.stored["astralemu-volume"], "70");
});
