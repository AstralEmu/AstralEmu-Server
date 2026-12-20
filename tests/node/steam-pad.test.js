"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { FakeElement, runScript, flush } = require("./support");

const NGINX = path.join(__dirname, "..", "..", "docker", "nginx");
const SCRIPT = path.join(NGINX, "steam-pad.js");
const LAYOUTS = require(path.join(NGINX, "pads.json"));

// An element with the pointer surface the pad uses.
function element(tag) {
  const node = new FakeElement(tag);
  const listeners = {};
  const classes = new Set();
  let text = "";
  Object.defineProperty(node, "textContent", {
    get: () => text,
    set: (value) => {
      text = value;
      node.children.length = 0;
    },
  });
  node.classList = {
    add: (name) => classes.add(name),
    remove: (name) => classes.delete(name),
    contains: (name) => classes.has(name),
  };
  node.addEventListener = (name, handler) => {
    listeners[name] = handler;
  };
  node.fire = (name, extra = {}) => {
    const seen = [];
    listeners[name]({
      preventDefault: () => seen.push("default"),
      stopPropagation: () => seen.push("stop"),
      pointerId: 1,
      ...extra,
    });
    return seen;
  };
  node.setPointerCapture = (finger) => {
    node.captured = finger;
  };
  node.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 100,
    height: 100,
  });
  return node;
}

function load(options = {}) {
  const {
    pathname = "/steampage/stream.html",
    search = "?hostId=1",
    real,
    touch = 0,
    width = 1000,
    height = 600,
    layouts = { ok: true, json: () => Promise.resolve(LAYOUTS) },
    video = {},
  } = options;
  const body = element("body");
  const state = {
    video,
    timers: [],
    events: [],
    errors: [],
    handlers: {},
    turn: false,
  };
  const window = {
    location: { pathname, search },
    navigator: { maxTouchPoints: touch, getGamepads: real },
    innerWidth: width,
    innerHeight: height,
    setTimeout: (fn) => state.timers.push(fn),
    addEventListener: (name, handler) => {
      state.handlers[name] = handler;
    },
    dispatchEvent: (event) => state.events.push(event),
    Event: function (type) {
      this.type = type;
    },
  };
  runScript(SCRIPT, {
    window,
    document: {
      body,
      documentElement: {
        getAttribute: (name) =>
          state.turn && name === "data-astralemu-turned" ? "1" : null,
      },
      createElement: element,
      querySelector: () => state.video,
    },
    fetch: () => Promise.resolve(layouts),
    console: { error: (...args) => state.errors.push(args) },
  });
  const find = (match) => {
    const all = [];
    const walk = (node) => {
      all.push(node);
      node.children.forEach(walk);
    };
    walk(body);
    return all.filter(match);
  };
  return {
    ...state,
    state,
    setTurn: (value) => {
      state.turn = value;
    },
    window,
    body,
    find,
    pad: () => window.navigator.getGamepads()[16],
    label: (text) => find((node) => node.textContent === text)[0],
    kind: (name) => find((node) => (node.className || "").includes(name)),
    root: () => find((node) => node.id === "astralemu-pad")[0],
  };
}

test("leaves the bridge's other pages alone", () => {
  const page = load({ pathname: "/steampage/" });
  assert.equal(page.window.navigator.getGamepads, undefined);
  assert.equal(page.events.length, 0);
});

test("adds a standard pad beside the real ones and announces it", () => {
  const page = load({ real: () => ["mine"] });
  const list = page.window.navigator.getGamepads();
  assert.equal(list[0], "mine");
  assert.equal(list[16].mapping, "standard");
  assert.equal(list[16].buttons.length, 17);
  assert.equal(page.events[0].type, "gamepadconnected");
  assert.equal(page.events[0].gamepad, list[16]);
});

test("waits for the stream before announcing, with no real pad API", () => {
  const page = load({ video: null });
  assert.equal(page.events.length, 0);
  page.state.video = {};
  page.timers.shift()();
  assert.equal(page.events.length, 1);
  assert.equal(page.window.navigator.getGamepads().length, 17);
});

test("draws the whole pad without a console, shown only on touch", async () => {
  const page = load();
  await flush();
  assert.equal(page.root().hidden, true);
  assert.ok(page.label("STEAM"));
  assert.equal(page.kind("astralemu-stick").length, 2);
  const toggle = page.find((node) => node.id === "astralemu-pad-toggle")[0];
  toggle.fire("click");
  assert.equal(page.root().hidden, false);
  page.window.innerWidth = 500;
  const count = page.root().children.length;
  page.handlers.resize();
  assert.equal(page.root().children.length, count);
});

test("draws the console's own buttons", async () => {
  const page = load({ search: "?platform=snes", touch: 2 });
  await flush();
  assert.equal(page.root().hidden, false);
  assert.ok(page.label("SELECT"));
  assert.equal(page.label("STEAM"), undefined);
  assert.equal(page.kind("astralemu-stick").length, 0);
});

test("a portrait window shows the pad", async () => {
  const page = load({ width: 400, height: 800 });
  await flush();
  assert.equal(page.root().hidden, false);
});

test("a button is down while its finger holds it", async () => {
  const page = load();
  await flush();
  const a = page.label("A");
  a.fire("pointerdown");
  assert.equal(a.captured, 1);
  assert.ok(a.classList.contains("pressed"));
  assert.equal(page.pad().buttons[0].pressed, true);
  a.fire("pointermove", { pointerId: 2 });
  a.fire("pointerup", { pointerId: 2 });
  assert.equal(page.pad().buttons[0].value, 1);
  a.fire("pointermove");
  a.fire("pointercancel");
  assert.equal(page.pad().buttons[0].pressed, false);
});

test("the cross presses the directions under the finger", async () => {
  const page = load();
  await flush();
  const [cross] = page.kind("astralemu-cross");
  const down = () =>
    [12, 13, 14, 15].map((at) => page.pad().buttons[at].pressed);
  cross.fire("pointerdown", { clientX: 100, clientY: 0 });
  assert.deepEqual(down(), [true, false, false, true]);
  cross.fire("pointermove", { clientX: 0, clientY: 100 });
  assert.deepEqual(down(), [false, true, true, false]);
  cross.fire("pointerup");
  assert.deepEqual(down(), [false, false, false, false]);
});

test("a stick follows the finger and springs back", async () => {
  const page = load();
  await flush();
  const right = page.kind("astralemu-stick")[1];
  right.fire("pointerdown", { clientX: 70, clientY: 50 });
  assert.deepEqual([...page.pad().axes], [0, 0, 0.5, 0]);
  right.fire("pointerup");
  assert.deepEqual([...page.pad().axes], [0, 0, 0, 0]);
});

test("a console's C buttons push the right stick", async () => {
  const page = load({ search: "?platform=n64" });
  await flush();
  const up = page.label("C^");
  up.fire("pointerdown");
  assert.equal(page.pad().axes[3], -1);
  up.fire("pointerup");
  assert.equal(page.pad().axes[3], 0);
});

test("what lands on the pad does not reach the bridge", async () => {
  const page = load();
  await flush();
  assert.deepEqual(page.root().fire("mousedown"), ["stop"]);
  assert.deepEqual(page.root().fire("touchstart"), ["stop", "default"]);
  assert.deepEqual(page.root().fire("contextmenu"), ["stop", "default"]);
});

test("every layout names only controls the pad has", async () => {
  for (const platform of Object.keys(LAYOUTS)) {
    const page = load({ search: "?platform=" + platform });
    await flush();
    for (const control of page.kind("astralemu-control")) {
      control.fire("pointerdown", { clientX: 100, clientY: 50 });
      control.fire("pointerup");
    }
    assert.equal(page.pad().axes.length, 4, platform);
    assert.equal(page.pad().buttons.length, 17, platform);
  }
});

test("a layout file that does not come leaves the pad plugged", async () => {
  const page = load({ layouts: { ok: false, status: 404 } });
  await flush();
  assert.equal(page.root(), undefined);
  assert.match(page.errors[0][1].message, /404/);
  assert.equal(page.events.length, 1);
});

test("the pad turns with a turned picture and follows the bottom area upright", async () => {
  const page = load({ search: "?platform=standard", width: 500, height: 900 });
  await flush();
  const root = page.root();
  // Portrait without a turn: no turn of its own, and the box the screen
  // script publishes for the picture is cleared.
  assert.equal(root.style.transform, "");
  assert.equal(root.style.width, "", "no size of its own off the turn");
  // ...the first control hangs from the bottom 16:10 (500 x 10/16 = 312).
  const held = page.kind("astralemu-control")[0];
  assert.ok(
    Number(held.style.top.replace("px", "")) >= 900 - 313,
    held.style.top,
  );
  // A turned picture turns the drawn layout with it, and a flip redraws.
  page.setTurn(true);
  page.handlers["astralemu-layout"]();
  assert.equal(root.style.transform, "translate(-50%, -50%) rotate(90deg)");
  assert.equal(root.style.width, "900px");
  assert.equal(root.style.height, "500px");
  // Back upright: the transform goes and the offset returns.
  page.setTurn(false);
  page.handlers["astralemu-layout"]();
  assert.equal(root.style.transform, "");
  assert.equal(root.style.left, "");
});

test("the cross follows the finger in the pad's own frame, turned or not", async () => {
  const page = load({ search: "?platform=standard", width: 500, height: 900 });
  await flush();
  const cross = page.kind("astralemu-cross")[0];
  cross.fire("pointerdown", { clientX: 90, clientY: 50 });
  assert.equal(page.pad().buttons[15].pressed, true, "right");
  cross.fire("pointerup");

  page.setTurn(true);
  page.handlers["astralemu-layout"]();
  // The redraw builds fresh nodes; the finger takes the drawn one.
  const turnedCross = page.kind("astralemu-cross")[0];
  turnedCross.fire("pointerdown", { clientX: 90, clientY: 50 });
  assert.equal(
    page.pad().buttons[12].pressed,
    true,
    "the side is up when turned",
  );
  turnedCross.fire("pointerup");
  assert.equal(page.pad().buttons[12].pressed, false);
});
