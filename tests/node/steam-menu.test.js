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
  controls: { platform: "snes", core: "snes9x" },
  options: {
    engine: "retroarch",
    choices: {
      resolution: [1, 2],
      language: ["fr", "xx"],
      rotation: [0, 1],
      aspect: ["4:3"],
    },
  },
};

const PROFILE = {
  name: "SNES Controller",
  groups: {
    dpad: {
      elements: {
        UP: { label: "^", retroarch: "UP" },
        A: { label: "A", retroarch: "A" },
      },
    },
  },
  default_mapping: { buttons: { 12: "UP", 0: "A" }, axes: {} },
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
    profiles = null,
    pads = null,
    mapping2 = null,
  } = options;
  const body = element("body");
  const root = element("html");
  if (rotatable) {
    root.setAttribute("data-astralemu-rotatable", rotatable);
  }
  const media = [{ volume: 1 }];
  const state = {
    posts: [],
    listeners: {},
    windowListeners: {},
    events: [],
    left: [],
    stored: {},
    frames: [],
  };
  if (stored) {
    state.stored["astralemu-volume"] = stored;
  }
  state.pad = pads === -1 ? "none" : pads;
  const document = {
    readyState,
    body,
    documentElement: root,
    getElementById: (id) => {
      const walk = (node) =>
        node.id === id ? node : node.children.map(walk).find(Boolean);
      return walk(body);
    },
    removeEventListener: () => {},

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
    navigator: {
      getGamepads: () =>
        state.pad === "none" ? null : state.pad ? [state.pad] : [],
    },
    requestAnimationFrame: (callback) => {
      state.frames.push(callback);
      return state.frames.length;
    },
    cancelAnimationFrame: (id) => state.frames.splice(id - 1, 1),
    addEventListener: (name, handler) => {
      state.windowListeners[name] = handler;
    },
    removeEventListener: () => {},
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
    const refused =
      failure &&
      (failure.on || sent.action || "profile") ===
        (sent.action || (url.includes("controllers") ? "profile" : "mapping"));
    const bodyJSON = refused
      ? failure.body
      : url === "/_astralemu/settings"
        ? (options.saved ?? {})
        : sent.action === "describe"
          ? describe
          : url === "/_astralemu/retroarch/controllers/snes"
            ? profiles
            : url === "/_astralemu/retroarch/settings/snes9x/button-mapping"
              ? mapping2 === undefined
                ? { buttons: { 0: "A", 12: "UP" }, axes: {} }
                : mapping2
              : {};
    return Promise.resolve({
      ok: !refused,
      status: refused ? 409 : 200,
      json: () => Promise.resolve(bodyJSON),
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

test("a non-RetroArch game offers no controls", async () => {
  const page = await opened({
    describe: { ...ALL, controls: null },
  });
  assert.equal(page.button("Controls").hidden, true);
});

const ask = {
  key: "a",
  code: "KeyA",
  preventDefault() {},
  stopPropagation() {},
};

test("the controls dialog maps, saves and resets", async () => {
  const page = await opened({ profiles: PROFILE });
  page.button("Controls").fire("click");
  await flush();
  assert.deepEqual(
    page.state.posts[1].url,
    "/_astralemu/retroarch/controllers/snes",
  );
  assert.deepEqual(
    page.state.posts[2].url,
    "/_astralemu/retroarch/settings/snes9x/button-mapping",
  );
  const list = page.find("astralemu-menu-remap");
  assert.equal(list.hidden, false);
  const rows = list.children;
  assert.equal(rows.length, 2);
  const row = (name) => rows.find((r) => r.children[1].textContent === name);
  assert.equal(row("A").children[3].textContent, "Map");
  // The saved mapping arrives in the fork's own body shape.
  assert.equal(row("A").children[2].textContent, "Pad B");
  assert.equal(row("UP").children[2].textContent, "Pad UP");
  assert.equal(page.find("astralemu-menu-save").hidden, false);
  assert.equal(page.find("astralemu-menu-reset").hidden, false);
  // Mapping by keyboard takes the fork's kb:<code> shape.
  row("UP").children[3].fire("click");
  page.state.listeners.keydown(ask);
  assert.equal(row("UP").children[2].textContent, "Key KeyA");
  page.find("astralemu-menu-save").fire("click");
  await flush();
  const put = page.state.posts[page.state.posts.length - 1];
  assert.equal(put.init.method, "PUT");
  assert.deepEqual(JSON.parse(put.init.body).buttons, {
    0: "A",
    "kb:KeyA": "UP",
  });
  assert.equal(page.find("astralemu-menu").hidden, true);
  assert.match(said(page), /next start/);
  // Reset puts the profile's defaults back in the tables.
  page.find("astralemu-menu-button").fire("click");
  page.button("Controls").fire("click");
  await flush();
  page.find("astralemu-menu-reset").fire("click");
  const list2 = page.find("astralemu-menu-remap");
  const row2 = (name) =>
    list2.children.find((r) => r.children[1].textContent === name);
  assert.equal(row2("A").children[2].textContent, "Pad B");
  row2("A").children[4].fire("click");
  assert.equal(row2("A").children[2].textContent, "");
});

test("a gamepad button maps by its standard name", async () => {
  const page = await opened({
    profiles: PROFILE,
    pads: {
      connected: true,
      buttons: [{ pressed: false }, { pressed: false }],
    },
  });
  page.button("Controls").fire("click");
  await flush();
  const list = page.find("astralemu-menu-remap");
  const row = (name) =>
    list.children.find((r) => r.children[1].textContent === name);
  row("UP").children[3].fire("click");
  assert.equal(said(page), "Press a button or key for UP");
  // Nothing pressed while it waits: the frame goes on, nothing is written.
  page.state.frames.shift()();
  assert.equal(said(page), "Press a button or key for UP");
  // A pressed standard B (index 0) maps on its standard name.
  page.state.pad.buttons[0].pressed = true;
  page.state.frames.shift()();
  assert.equal(row("UP").children[2].textContent, "Pad B");
  assert.equal(said(page), "");
  // Escape gives up without writing anything.
  row("UP").children[3].fire("click");
  page.state.listeners.keydown({ key: "Escape" });
  assert.equal(said(page), "");
  assert.equal(page.state.frames.length, 0);
});

test("a refused profile is reported", async () => {
  const page = await opened({
    failure: { on: "profile", body: { error: "unknown platform" } },
    profiles: PROFILE,
  });
  page.button("Controls").fire("click");
  await flush();
  assert.equal(said(page), "unknown platform");
});

test("a modifier key alone maps nothing", async () => {
  const page = await opened({
    profiles: PROFILE,
    pads: {
      connected: true,
      buttons: [{ pressed: false }, { pressed: false }],
    },
  });
  page.button("Controls").fire("click");
  await flush();
  page
    .find("astralemu-menu-remap")
    .children.find((r) => r.children[1].textContent === "UP")
    .children[3].fire("click");
  page.state.frames[0]();
  page.state.listeners.keydown({
    key: "Shift",
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(said(page), "Press a button or key for UP");
  // The frame queued while waiting is left harmless once the mapping is set.
  page.state.pad.buttons[0].pressed = true;
  page.state.frames[0]();
  page.state.frames.shift()();
  assert.equal(said(page), "");
});

test("no saved mapping starts from the profile defaults", async () => {
  const page = await opened({ profiles: PROFILE, mapping: null });
  page.button("Controls").fire("click");
  await flush();
  const row = page
    .find("astralemu-menu-remap")
    .children.find((r) => r.children[1].textContent === "A");
  assert.equal(row.children[2].textContent, "Pad B");
});

// The settings answer, or its absence, of one save slot.
test("the dialog speaks the fork's legacy and edge shapes", async () => {
  // A saved index no standard pad has is shown as its number.
  const page = await opened({
    profiles: PROFILE,
    mapping2: { buttons: { 17: "A", "gp:40": "UP" }, axes: {} },
  });
  page.button("Controls").fire("click");
  await flush();
  const row = page
    .find("astralemu-menu-remap")
    .children.find((r) => r.children[1].textContent === "A");
  const rowUp = page
    .find("astralemu-menu-remap")
    .children.find((r) => r.children[1].textContent === "UP");
  assert.equal(row.children[2].textContent, "Pad 17");
  assert.equal(rowUp.children[2].textContent, "Pad 40");
  // A browser before its first gamepad query reports no list at all.
  const waiting = await opened({
    profiles: PROFILE,
    pads: -1,
  });
  waiting.button("Controls").fire("click");
  await flush();
  waiting
    .find("astralemu-menu-remap")
    .children.find((r) => r.children[1].textContent === "UP")
    .children[3].fire("click");
  assert.equal(said(waiting), "Press a button or key for UP");
  waiting.state.frames.shift()();
  assert.equal(said(waiting), "Press a button or key for UP");
  // A gamepad arriving later is seen on the next frame.
  waiting.state.pad = { connected: true, buttons: [{ pressed: true }] };
  waiting.state.windowListeners.gamepadconnected();
  waiting.state.frames.shift()();
  assert.equal(
    waiting
      .find("astralemu-menu-remap")
      .children.find((r) => r.children[1].textContent === "UP").children[2]
      .textContent,
    "Pad B",
  );
});

test("the door answers the settings without an account of its own", async () => {
  const page = await opened({ profiles: PROFILE });
  page.button("Controls").fire("click");
  await flush();
  assert.equal(page.state.posts[2].init.body, undefined);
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

test("the settings dialog edits the account's options", async () => {
  const page = await opened({
    saved: { resolution: 2, emulators: { melonds: { rotation: 1 } } },
  });
  page.button("Settings").fire("click");
  await flush();
  const list = page.find("astralemu-menu-options");
  assert.equal(list.hidden, false);
  const select = (option) => page.find("astralemu-option-" + option);
  assert.equal(select("resolution").value, "2");
  assert.equal(select("language").value, "");
  assert.deepEqual(
    select("language").children.map((entry) => entry.textContent),
    ["Default", "French", "xx"],
  );
  assert.equal(select("rotation").children[2].textContent, "90°");
  assert.equal(select("aspect").children[1].textContent, "4:3");
  assert.equal(select("resolution").children[1].textContent, "1x");
  select("language").value = "fr";
  select("language").fire("change");
  select("resolution").value = "";
  select("resolution").fire("change");
  page.find("astralemu-menu-apply").fire("click");
  await flush();
  const put = page.state.posts[page.state.posts.length - 1];
  assert.equal(put.url, "/_astralemu/settings");
  assert.equal(put.init.method, "PUT");
  assert.deepEqual(JSON.parse(put.init.body), {
    emulators: { melonds: { rotation: 1 }, retroarch: { language: "fr" } },
  });
  assert.equal(page.find("astralemu-menu").hidden, true);
});

test("an emulator without options has no settings entry", async () => {
  const page = await opened({
    describe: { ...ALL, options: { engine: "mgba", choices: {} } },
  });
  assert.equal(page.button("Settings").hidden, true);
});

test("refused settings are reported", async () => {
  const failure = { on: "mapping", body: { error: "no settings" } };
  const page = await opened({ failure });
  page.button("Settings").fire("click");
  await flush();
  assert.equal(said(page), "no settings");
});

test("settings never saved start from an empty document", async () => {
  const page = await opened({});
  page.button("Settings").fire("click");
  await flush();
  page.find("astralemu-menu-apply").fire("click");
  await flush();
  const put = page.state.posts[page.state.posts.length - 1];
  assert.deepEqual(JSON.parse(put.init.body), {
    emulators: { retroarch: {} },
  });
});
