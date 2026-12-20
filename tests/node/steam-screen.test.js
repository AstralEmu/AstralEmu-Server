"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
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

// A Storage stand-in: the bridge keeps its settings in localStorage, and this
// script seeds the mouse mode there before the bridge starts.
function storage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (name) => (name in data ? data[name] : null),
    setItem: (name, value) => {
      data[name] = String(value);
    },
    removeItem: (name) => {
      delete data[name];
    },
    data,
  };
}

function load(options = {}) {
  const {
    pathname = "/steampage/",
    search = "",
    answers = {},
    bridge,
    manual = false,
    video = null,
    alone = false,
    mouseStorage = null,
    sessionStorage: session = null,
    touchPoints = 0,
    mouseEvent = true,
    layoutEvent = true,
    display = "ok",
    frames = null,
    level: brightness = 200,
    sampling = "canvas",
    systems = "ok",
    innerWidth = 1001,
    innerHeight = 600,
  } = options;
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
  // Without an explicit frame list the sampled picture is a lit one: the
  // older tests check timing, not brightness.
  const pending = frames ? [...frames] : [200];
  // A picture the test can dim and light up at will, whatever the number of
  // samples a poll takes.
  const sample = { level: brightness };
  const level = () => (pending.length > 1 ? pending.shift() : pending[0]);
  document.createElement = (tag) => {
    const node = create(tag);
    node.addEventListener = (_name, handler) => {
      node.click = handler;
    };
    if (tag === "canvas") {
      node.getContext = () => {
        if (sampling === "none") {
          return null;
        }
        return {
          drawImage: () => {},
          getImageData: () => {
            if (sampling === "throws") {
              throw new Error("tainted");
            }
            const data = new Uint8ClampedArray(32 * 18 * 4);
            const value = frames ? level() : sample.level;
            for (let at = 0; at < data.length; at += 4) {
              data[at] = value;
              data[at + 1] = value;
              data[at + 2] = value;
              data[at + 3] = 255;
            }
            return { data };
          },
        };
      };
    }
    return node;
  };
  const opened = [];
  const errors = [];
  const warnings = [];
  const displays = [];
  const timers = [];
  const handlers = {};
  const posts = [];
  const layoutEvents = [];
  // What a real browser would hand dispatchEvent for the pad's redraw.
  const eventCtor = function (type) {
    this.type = type;
  };
  document.querySelector = (selector) => (selector === "video" ? video : null);
  const window = {
    location: {
      pathname,
      search,
      origin: "http://romm.test",
      replace: (url) => opened.push(url),
      reload: () => opened.push("reload"),
    },
    navigator:
      touchPoints === null ? undefined : { maxTouchPoints: touchPoints },
    // The page never writes these: tests pass their own stores to prove it.
    localStorage: mouseStorage || storage(),
    sessionStorage: session || storage(),
    parent: { postMessage: (...args) => posts.push(args) },
    innerWidth,
    innerHeight,
    dispatchEvent: (event) => layoutEvents.push(event),
    ...(mouseEvent
      ? {
          MouseEvent: function (type, init) {
            this.type = type;
            this.clientX = init.clientX;
            this.clientY = init.clientY;
            this.button = init.button;
          },
        }
      : {}),
    ...(layoutEvent ? { Event: eventCtor } : {}),
    devicePixelRatio: 1.5,
    setTimeout: (fn, ms) => (manual ? timers.push({ fn, ms }) : fn()),
    addEventListener: (name, handler) => {
      handlers[name] = handler;
    },
    app: bridge && { requestFullscreen: () => calls.push("bridge") },
  };
  if (alone) {
    window.parent = window;
  }
  const fetch = (url, init) => {
    if (url === "/_astralemu/display") {
      displays.push({ ...init, body: JSON.parse(init.body) });
      return display === "down"
        ? Promise.reject(new Error("offline"))
        : Promise.resolve({ ok: display === "ok", status: 502 });
    }
    if (url === "/_astralemu/systems.json" && systems === "down") {
      return Promise.reject(new Error("offline"));
    }
    requested.push(url);
    const answer = answers[url];
    return Promise.resolve({
      ok: answer !== undefined,
      status: 401,
      text: () => Promise.resolve(answer),
      json: () => Promise.resolve(JSON.parse(answer)),
    });
  };
  runScript(SCRIPT, {
    window,
    document,
    fetch,
    console: {
      error: (...args) => errors.push(args),
      warn: (...args) => warnings.push(args),
    },
  });
  const run = () => {
    const due = timers.splice(0);
    due.forEach((timer) => timer.fn());
    return due;
  };
  return {
    document,
    html,
    body,
    classes,
    calls,
    requested,
    opened,
    sample,
    errors,
    warnings,
    displays,
    layoutEvents,
    eventCtor,
    window,
    handlers,
    timers,
    posts,
    run,
  };
}

const cover = (page) =>
  page.html.children.find((node) => node.id === "astralemu-loading");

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
  assert.deepEqual(
    page.displays.map((call) => [call.method, call.credentials, call.body]),
    [["POST", "same-origin", { width: 1502, height: 900 }]],
    "the box's display takes the stream's size first",
  );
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

test("a cover stands in for the bridge while it decides, then goes", async () => {
  const page = load({
    manual: true,
    answers: {
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Steam Big Picture"),
    },
  });
  assert.ok(cover(page));
  assert.equal(cover(page).attributes.role, "status");
  await flush();
  assert.equal(page.opened.length, 1);
  assert.ok(cover(page), "kept while the stream page loads");
  page.run();
  assert.equal(cover(page), undefined, "the safety timer ends it");
});

test("with nothing to stream the cover gives the bridge's page back", async () => {
  const page = load({
    manual: true,
    answers: { "api/hosts": hosts({ host_id: 1, paired: "NotPaired" }) },
  });
  await flush();
  assert.equal(cover(page), undefined);
  assert.ok(page.classes.includes("astralemu-decided"));
});

test("a refused host list gives the bridge's page back too", async () => {
  const page = load({ manual: true });
  await flush();
  assert.equal(cover(page), undefined);
});

test("the cover stays until the picture runs, then goes", () => {
  const video = { readyState: 2, currentTime: 0 };
  const page = load({
    pathname: "/steampage/stream.html",
    manual: true,
    video,
  });
  assert.ok(cover(page));
  assert.equal(page.timers.length, 1);
  assert.equal(page.timers[0].ms, 250);
  page.run();
  assert.ok(cover(page));
  video.readyState = 4;
  video.currentTime = 0.2;
  page.run();
  assert.equal(page.timers[0].ms, 600);
  assert.ok(cover(page));
  page.run();
  assert.equal(cover(page), undefined);
  // The page around it is told, so that its own cover follows the same course.
  const origin = "http://romm.test";
  assert.deepEqual(page.posts, [
    [{ astralemu: "loading" }, origin],
    [{ astralemu: "picture" }, origin],
  ]);
});

test("a page opened alone has nobody to tell", () => {
  const page = load({
    pathname: "/steampage/stream.html",
    alone: true,
    manual: true,
  });
  assert.ok(cover(page));
  assert.deepEqual(page.posts, []);
});

test("the cover stays over a black picture and goes once a frame lights up", () => {
  const page = load({
    pathname: "/steampage/stream.html",
    search: SIZED,
    manual: true,
    video: { readyState: 4, currentTime: 1 },
    // The page samples the first frame as soon as it decides.
    level: 0,
  });
  assert.ok(cover(page), "a black frame is not the picture");
  page.run();
  assert.ok(cover(page), "still black: the cover stays");
  page.run();
  assert.ok(cover(page), "still black: the cover stays");
  page.run();
  assert.ok(cover(page), "still black: the cover stays");
  page.sample.level = 200;
  page.run();
  assert.ok(cover(page), "a lit frame settles before the cover goes");
  page.run();
  assert.equal(cover(page), undefined, "a lit frame takes the cover off");
});

test("a canvas that cannot sample does not hold the cover", () => {
  const page = load({
    pathname: "/steampage/stream.html",
    search: SIZED,
    manual: true,
    video: { readyState: 4, currentTime: 1 },
    frames: [0],
    sampling: "none",
  });
  page.run().forEach((timer) => timer.fn());
  assert.equal(cover(page), undefined);
});

test("a frame the page cannot read is trusted rather than hidden", () => {
  const page = load({
    pathname: "/steampage/stream.html",
    search: SIZED,
    manual: true,
    video: { readyState: 4, currentTime: 1 },
    frames: [0],
    sampling: "throws",
  });
  page.run().forEach((timer) => timer.fn());
  assert.equal(cover(page), undefined);
});

test("a stream that never starts leaves the bridge's messages visible", () => {
  const page = load({ pathname: "/steampage/stream.html", manual: true });
  for (let poll = 0; poll < 120; poll += 1) {
    assert.ok(cover(page));
    page.run();
  }
  assert.equal(cover(page), undefined);
  assert.equal(page.timers.length, 0);
});

const SIZED =
  "?hostId=3&appId=8&videoSize=custom&videoSizeCustom.width=1502" +
  "&videoSizeCustom.height=900";

function resized(page, width, height) {
  page.window.innerWidth = width;
  page.window.innerHeight = height;
  page.handlers.resize();
  return page.timers.filter((timer) => timer.ms === 700);
}

test("a window that changed size starts the stream again at that size", async () => {
  const page = load({
    pathname: "/steampage/stream.html",
    search: SIZED,
    manual: true,
  });
  resized(page, 1001, 600).forEach((timer) => timer.fn());
  assert.deepEqual(page.opened, [], "same size: nothing to do");
  resized(page, 1003, 601).forEach((timer) => timer.fn());
  assert.deepEqual(page.opened, [], "a few pixels are not worth a restart");
  const due = [
    ...resized(page, 800, 500).slice(-1),
    ...resized(page, 1400, 700).slice(-1),
  ];
  due.forEach((timer) => timer.fn());
  await flush();
  assert.deepEqual(page.posts.slice(-1), [
    [{ astralemu: "loading" }, "http://romm.test"],
  ]);
  assert.deepEqual(
    page.displays.map((call) => call.body),
    [{ width: 2100, height: 1050 }],
  );
  assert.deepEqual(page.opened, [
    "stream.html?hostId=3&appId=8&videoSize=custom" +
      "&videoSizeCustom.width=2100&videoSizeCustom.height=1050",
  ]);
});

test("without a host and app in the address nothing restarts", () => {
  const page = load({
    pathname: "/steampage/stream.html",
    search: "?videoSizeCustom.width=1&videoSizeCustom.height=1",
    manual: true,
  });
  resized(page, 1400, 700).forEach((timer) => timer.fn());
  assert.deepEqual(page.opened, []);
  const plain = load({ pathname: "/steampage/stream.html", manual: true });
  resized(plain, 1400, 700).forEach((timer) => timer.fn());
  assert.deepEqual(plain.opened, []);
});

const SHAPES = JSON.stringify({ gba: { native: [240, 160] } });

test("a game opened from Play takes the game's shape, turned in a portrait window", async () => {
  const page = load({
    manual: true,
    innerWidth: 400,
    innerHeight: 800,
    search: "?platform=gba",
    answers: {
      "/_astralemu/systems.json": SHAPES,
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Steam Big Picture"),
    },
  });
  await flush();
  // A 600x1200 device window holds the turned 3:2 game at 900x600.
  assert.deepEqual(page.displays[0].body, { width: 900, height: 600 });
  // The stream page learns the game's shape from this address, so the
  // platform travels with the stream.
  assert.deepEqual(page.opened, [
    "stream.html?hostId=1&appId=7&videoSize=custom" +
      "&videoSizeCustom.width=900&videoSizeCustom.height=600" +
      "&platform=gba",
  ]);
});

test("the stream Play starts keeps the game's shape after the navigation", async () => {
  // The bridge leaves its host list for the stream page: the shape has to
  // survive that navigation, or the game would come back turned upright and
  // the next resize would restart the stream at the window's size.
  const first = load({
    manual: true,
    innerWidth: 400,
    innerHeight: 800,
    search: "?platform=gba",
    answers: {
      "/_astralemu/systems.json": SHAPES,
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Steam Big Picture"),
    },
  });
  await flush();
  const video = { readyState: 4, currentTime: 1, style: {} };
  const second = load({
    pathname: "/steampage/stream.html",
    search: "?" + first.opened[0].split("?")[1],
    innerWidth: 400,
    innerHeight: 800,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": SHAPES },
  });
  await flush();
  second.timers.forEach((timer) => timer.fn());
  assert.equal(
    video.style.transform,
    "translate(-50%, -50%) rotate(90deg)",
    "the picture is turned on the page the stream really lands on",
  );
});

test("a landscape window keeps the picture upright and window-sized", async () => {
  const page = load({
    manual: true,
    innerWidth: 1000,
    innerHeight: 500,
    search: "?platform=gba",
    answers: {
      "/_astralemu/systems.json": SHAPES,
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Steam Big Picture"),
    },
  });
  await flush();
  assert.deepEqual(page.displays[0].body, { width: 1500, height: 750 });
});

test("Steam itself is never turned, whatever the window", async () => {
  const page = load({
    manual: true,
    innerWidth: 400,
    innerHeight: 800,
    answers: {
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Steam Big Picture"),
    },
  });
  await flush();
  assert.deepEqual(page.displays[0].body, { width: 600, height: 1200 });
  assert.equal(page.opened[0].includes("videoSizeCustom.width=600"), true);
});

test("a picture turned a quarter takes the game's shape and maps the pointer back", async () => {
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 900 }),
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=600&videoSizeCustom.height=1200&platform=gba",
    innerWidth: 400,
    innerHeight: 800,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": SHAPES },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  assert.equal(video.style.transform, "translate(-50%, -50%) rotate(90deg)");
  assert.equal(video.style.width, "600px");
  assert.equal(video.style.height, "400px");
  // A quarter turn sends the top left of the window to the top right of the game.
  const event = { clientX: 150, clientY: 225 };
  page.handlers.mousemove(event);
  assert.equal(event.clientX, 150);
  assert.equal(event.clientY, 675);
});

test("an upright picture leaves the pointer alone", async () => {
  const event = { clientX: 150, clientY: 225 };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=600&videoSizeCustom.height=1200",
    innerWidth: 400,
    innerHeight: 800,
    manual: true,
  });
  await flush();
  page.handlers.mousemove(event);
  assert.deepEqual(event, { clientX: 150, clientY: 225 });
});

test("a turned page without a picture, or with an empty one, leaves the event alone", async () => {
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=600&videoSizeCustom.height=1200&platform=gba",
    innerWidth: 400,
    innerHeight: 800,
    manual: true,
    answers: { "/_astralemu/systems.json": SHAPES },
  });
  await flush();
  const bare = { clientX: 1, clientY: 2 };
  page.handlers.mousemove(bare);
  assert.deepEqual(bare, { clientX: 1, clientY: 2 }, "no picture in the page");
  const empty = {
    readyState: 4,
    currentTime: 1,
    style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 900 }),
  };
  const flat = { clientX: 1, clientY: 2 };
  const other = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=600&videoSizeCustom.height=1200&platform=gba",
    innerWidth: 400,
    innerHeight: 800,
    video: empty,
    manual: true,
    answers: { "/_astralemu/systems.json": SHAPES },
  });
  await flush();
  other.handlers.mousemove(flat);
  assert.deepEqual(flat, { clientX: 1, clientY: 2 }, "a picture with no width");
});

test("a shape list that cannot be read still starts the stream", async () => {
  const page = load({
    manual: true,
    innerWidth: 400,
    innerHeight: 800,
    search: "?platform=gba",
    answers: {
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Steam Big Picture"),
    },
  });
  await flush();
  assert.deepEqual(page.displays[0].body, { width: 600, height: 1200 });
  assert.equal(page.opened.length, 1);
});

test("a shape list that cannot be reached still starts the stream", async () => {
  const page = load({
    manual: true,
    innerWidth: 400,
    innerHeight: 800,
    search: "?platform=gba",
    systems: "down",
    answers: {
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Steam Big Picture"),
    },
  });
  await flush();
  assert.deepEqual(page.displays[0].body, { width: 600, height: 1200 });
});

test("the turned layout comes and goes with the window's shape", async () => {
  const video = {
    readyState: 4,
    currentTime: 1,
    style: { maxWidth: "1001px", maxHeight: "600px" },
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=1500&videoSizeCustom.height=750&platform=gba",
    innerWidth: 1000,
    innerHeight: 500,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": SHAPES },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  assert.equal(
    video.style.transform,
    undefined,
    "a landscape window is left alone",
  );
  assert.equal(video.style.maxWidth, "1001px", "and keeps the bridge's cap");
  resized(page, 500, 1000).forEach((timer) => timer.fn());
  await flush();
  assert.equal(page.opened.length, 1, "a portrait window starts it again");
  assert.match(
    page.opened[0],
    /videoSizeCustom\.width=1124&videoSizeCustom\.height=750/,
  );
  assert.equal(video.style.transform, undefined, "nothing is turned in place");
  assert.equal(video.style.maxWidth, "1001px", "the old page keeps its cap");
});

test("a game that starts on a black screen is turned all the same", async () => {
  const video = {
    readyState: 0,
    currentTime: 0,
    style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400 }),
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=600&videoSizeCustom.height=400&platform=gba",
    innerWidth: 400,
    innerHeight: 800,
    video,
    manual: true,
    level: 0,
    answers: { "/_astralemu/systems.json": SHAPES },
  });
  await flush();
  assert.equal(
    video.style.transform,
    "translate(-50%, -50%) rotate(90deg)",
    "turned at the first poll, before any picture is lit",
  );
  assert.equal(page.timers.length, 1, "and the polling goes on");
  assert.equal(video.style.width, "600px");
  assert.equal(video.style.height, "400px");
});

// The consoles the fork has no RetroArch core for (GameCube and Dreamcast
// were already covered): this file's own descriptors for them come from the
// emulators that really run them on the streaming box, measured there from
// the emulators' own settings (2026-12-20: Ryujinx renders Fixed16x9,
// Eden and Lichii keep the console's 16:9 aspect, Cemu keeps the TV's).
const REAL = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "..", "..", "docker", "nginx", "systems.json"),
    "utf8",
  ),
);
const NO_CORE = ["switch", "switch-2", "wiiu"];

test("the consoles whose cores the fork never covered are described", () => {
  for (const slug of NO_CORE) {
    let found = REAL[slug];
    assert.ok(found, slug + " has a descriptor");
    assert.ok(
      found.native[0] > found.native[1],
      slug + " is a widescreen game",
    );
  }
});

test("a widescreen console from Play turns and fills the portrait window", async () => {
  const page = load({
    manual: true,
    innerWidth: 400,
    innerHeight: 800,
    search: "?platform=switch",
    answers: {
      "/_astralemu/systems.json": JSON.stringify(REAL),
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Steam Big Picture"),
    },
  });
  await flush();
  // The device window is 600x1200: the 16:9 game fills it turned at 1066x600.
  const ratio = REAL.switch.native[1] / REAL.switch.native[0];
  const round = Math.round(600 / ratio);
  assert.deepEqual(page.displays[0].body, {
    width: round - (round % 2),
    height: 600,
  });
  assert.equal(page.opened[0].includes("&platform=switch"), true);
});

test("a widescreen console's picture is turned and its pointer maps back", async () => {
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    // The upright element: the game's own shape as the window holds it (400
    // wide, 16:9 tall), laid out then turned.
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 450 }),
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=600&videoSizeCustom.height=1200&platform=wiiu",
    innerWidth: 400,
    innerHeight: 800,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  // The game fills the window's height across, and the window's width caps
  // it: 450 is longer than the 400-pixel window, so the turn keeps 400 and
  // the across side follows the ratio.
  const ratio = REAL.wiiu.native[1] / REAL.wiiu.native[0];
  assert.equal(video.style.transform, "translate(-50%, -50%) rotate(90deg)");
  assert.equal(video.style.width, Math.round(400 / ratio) + "px");
  assert.equal(video.style.height, "400px");
  // The remap follows the angle alone: the event's coordinates are replaced
  // whatever the game's ratio is.
  const event = { clientX: 112, clientY: 225 };
  page.handlers.mousemove(event);
  assert.equal(event.clientX, 400);
  assert.equal(event.clientY, 387);
});

const OFFERED = {
  "api/hosts": hosts({ host_id: 2, paired: "Paired" }),
  "api/apps?host_id=2": apps("Steam Big Picture"),
};

test("a box that refuses the display size is logged and the stream still starts", async () => {
  const page = load({ display: "refused", answers: OFFERED });
  await flush();
  assert.equal(page.warnings.length, 1);
  assert.equal(page.warnings[0][1], 502);
  assert.equal(page.opened.length, 1);
});

test("a box that cannot be reached is logged and the stream still starts", async () => {
  const page = load({ display: "down", answers: OFFERED });
  await flush();
  assert.equal(page.warnings.length, 1);
  assert.equal(page.warnings[0][1].message, "offline");
  assert.equal(page.opened.length, 1);
});

test("the bridge's mouse mode is left alone: no write, no reload", () => {
  const page = load({ mouseStorage: storage({}) });
  assert.deepEqual(page.opened, []);
  assert.equal(page.window.localStorage.getItem("mlSettings"), null);
  assert.equal(page.window.sessionStorage.getItem("astralemu-mouse"), null);
});

test("the relative mode the old page forced is removed, with one reload", () => {
  const page = load({
    mouseStorage: storage({
      mlSettings: JSON.stringify({ mouseMode: "relative" }),
    }),
  });
  assert.equal(page.window.localStorage.getItem("mlSettings"), null);
  assert.equal(
    page.window.sessionStorage.getItem("astralemu-mouse-repaired"),
    "1",
  );
  assert.deepEqual(page.opened, ["reload"]);
  assert.deepEqual(page.posts, [], "nothing is drawn before the reload");
});

test("the user's own settings are left alone", () => {
  const mine = { mouseMode: "localCursor", localCursorSensitivity: 2 };
  const page = load({
    mouseStorage: storage({ mlSettings: JSON.stringify(mine) }),
  });
  assert.deepEqual(
    page.window.localStorage.getItem("mlSettings"),
    JSON.stringify(mine),
  );
  assert.deepEqual(page.opened, []);
});

test("any other stored shape is left alone", () => {
  for (const stored of [
    { mouseMode: "relative", fps: 30 },
    { mouseMode: "follow" },
    { videoSize: "custom" },
    [],
  ]) {
    const page = load({
      mouseStorage: storage({ mlSettings: JSON.stringify(stored) }),
    });
    assert.deepEqual(page.opened, [], JSON.stringify(stored));
  }
});

test("a second load in the same session does not repair again", () => {
  const page = load({
    mouseStorage: storage({
      mlSettings: JSON.stringify({ mouseMode: "relative" }),
    }),
    sessionStorage: storage({ "astralemu-mouse-repaired": "1" }),
  });
  assert.deepEqual(page.opened, []);
  assert.notEqual(page.window.localStorage.getItem("mlSettings"), null);
});

test("a stored value that is not JSON is left alone", () => {
  const page = load({ mouseStorage: storage({ mlSettings: "not json" }) });
  assert.equal(page.window.localStorage.getItem("mlSettings"), "not json");
  assert.deepEqual(page.opened, []);
});

test("a storage that refuses reads leaves the bridge's own mode", () => {
  const page = load({
    mouseStorage: {
      getItem: () => {
        throw new Error("refused");
      },
      setItem: () => {
        throw new Error("refused");
      },
    },
  });
  assert.deepEqual(page.opened, []);
});

test("a session store that refuses reads leaves the bridge's own mode", () => {
  const page = load({
    mouseStorage: storage({}),
    sessionStorage: {
      getItem: () => {
        throw new Error("refused");
      },
      setItem: () => {
        throw new Error("refused");
      },
    },
  });
  assert.deepEqual(page.opened, []);
});

test("a page without a navigator still repairs the old forced mode", () => {
  const page = load({
    mouseStorage: storage({
      mlSettings: JSON.stringify({ mouseMode: "relative" }),
    }),
    touchPoints: null,
  });
  assert.equal(page.window.localStorage.getItem("mlSettings"), null);
  assert.deepEqual(page.opened, ["reload"]);
});

test("the seeding happens once per session", () => {
  const session = storage({ "astralemu-mouse": "1" });
  const page = load({ mouseStorage: storage({}), sessionStorage: session });
  assert.deepEqual(page.opened, []);
});

test("a touch device keeps the bridge's own absolute mode", () => {
  const page = load({
    mouseStorage: storage({}),
    touchPoints: 2,
  });
  assert.deepEqual(page.opened, []);
  assert.equal(page.window.localStorage.getItem("mlSettings"), null);
});

test("the button uses the bridge's own fullscreen when there is one", () => {
  const page = load({ pathname: "/steampage/stream.html", bridge: true });
  page.body.children[0].click();
  assert.deepEqual(page.calls, ["bridge"]);
});

test("the menu's rotate button flips a portrait game and restarts the stream", async () => {
  const store = storage();
  const open = () =>
    load({
      pathname: "/steampage/stream.html",
      search:
        "?hostId=3&appId=8&videoSizeCustom.width=600&videoSizeCustom.height=1200&platform=gba",
      innerWidth: 400,
      innerHeight: 800,
      manual: true,
      mouseStorage: store,
      answers: { "/_astralemu/systems.json": SHAPES },
    });
  const page = open();
  await flush();
  assert.equal(page.html.attributes["data-astralemu-rotatable"], "1");
  page.handlers["astralemu-rotate"]();
  await flush();
  assert.equal(store.data["astralemu-rotation"], "1");
  assert.deepEqual(page.displays.at(-1).body, { width: 600, height: 1200 });
  assert.match(page.opened.at(-1), /hostId=3&appId=8&.*width=600/);
  const again = open();
  await flush();
  again.handlers["astralemu-rotate"]();
  await flush();
  assert.equal(store.data["astralemu-rotation"], "0");
  assert.match(again.opened.at(-1), /width=900&videoSizeCustom.height=600/);
});

test("a storage that refuses keeps the picture as it is", async () => {
  const page = load({
    pathname: "/steampage/stream.html",
    search: "?hostId=3&platform=gba",
    innerWidth: 400,
    innerHeight: 800,
    manual: true,
    mouseStorage: {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    },
    answers: { "/_astralemu/systems.json": SHAPES },
  });
  await flush();
  page.handlers["astralemu-rotate"]();
  await flush();
  assert.equal(page.opened.length, 0);
  assert.ok(page.warnings.length);
});
test("a DS in a tall window sits at the top and marks the pad's area", async () => {
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    videoWidth: 256,
    videoHeight: 384,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700 }),
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=500&videoSizeCustom.height=700&platform=nds",
    innerWidth: 500,
    innerHeight: 900,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  // The upright game takes its own shape across the width, at the top:
  // 500 wide is 750 tall at 2:3, within the 900-pixel window.
  assert.equal(video.style.transform, undefined);
  assert.equal(video.style.width, "500px");
  assert.equal(video.style.height, "750px");
  assert.equal(video.style.top, "0");
  assert.equal(page.html.attributes["data-astralemu-turned"], "0");
});

test("a DS touch on the bottom screen reaches the bridge as one mouse, one finger at a time", async () => {
  const emitted = [];
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    videoWidth: 256,
    videoHeight: 384,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700 }),
    closest: () => null,
    dispatchEvent: (event) => emitted.push(event),
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=500&videoSizeCustom.height=700&platform=nds",
    innerWidth: 500,
    innerHeight: 900,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  video.emitted = emitted;
  const touch = (clientX, clientY) => ({
    clientX,
    clientY,
    preventDefault: () => touch.stopped.push("default"),
    stopImmediatePropagation: () => touch.stopped.push("stop"),
    changedTouches: [{ identifier: 7, clientX, clientY }],
    target: video,
  });
  touch.stopped = [];

  // The top screen is not touchable: nothing reaches the bridge.
  page.handlers.touchstart(touch(250, 200));
  assert.deepEqual(emitted, []);
  assert.deepEqual(touch.stopped, ["default", "stop"]);

  // The bottom screen is: a position, then the button.
  page.handlers.touchstart(touch(250, 500));
  assert.deepEqual(
    emitted.map((event) => event.type),
    ["mousemove", "mousedown"],
  );
  const last = emitted.at(-1);
  assert.equal(last.clientX, 250);
  assert.equal(last.clientY, 500);
  assert.equal(last.button, 0);
  // One finger holds the button: a second one waits.
  page.handlers.touchstart(touch(300, 500));
  assert.equal(emitted.length, 2);
  // The held finger moves the pointer.
  page.handlers.touchmove(touch(300, 500));
  assert.equal(emitted.length, 3);
  assert.equal(emitted[2].type, "mousemove");
  // Lifting it releases, and the next finger may take over.
  page.handlers.touchend(touch(300, 500));
  assert.equal(emitted.at(-1).type, "mouseup");
  page.handlers.touchcancel(touch(300, 500));
  assert.equal(emitted.length, 4);
  assert.equal(touch.stopped.filter((stop) => stop === "stop").length, 6);
});

test("a game's touch outside its zone, and on the pad, leaves the bridge alone", async () => {
  const emitted = [];
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    videoWidth: 256,
    videoHeight: 384,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700 }),
    closest: () => null,
    dispatchEvent: (event) => emitted.push(event),
  };
  // A 3DS: 10 percent white at both sides of the stream, on top of the
  // bottom-half zone.
  const held = {
    ...REAL,
    "3ds": REAL["3ds"],
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=500&videoSizeCustom.height=700&platform=3ds",
    innerWidth: 500,
    innerHeight: 900,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  const touch = (clientX, clientY, target) => ({
    clientX,
    clientY,
    preventDefault: () => {},
    stopImmediatePropagation: () => {},
    changedTouches: [{ identifier: 1, clientX, clientY }],
    target,
  });
  // In the left white band (the stream holds the 400x480 game in a 500-wide
  // window, so the first 50 pixels are white).
  page.handlers.touchstart(touch(20, 600, video));
  assert.deepEqual(emitted, []);
  // In the bottom screen, past the band: the press lands.
  page.handlers.touchstart(touch(400, 600, video));
  assert.equal(emitted.length, 2);
  // The pad and the menu keep their own touches.
  const mine = { closest: () => ({ id: "astralemu-pad" }) };
  ["touchstart", "touchmove", "touchend"].forEach((name) =>
    page.handlers[name](touch(250, 500, mine)),
  );
  assert.equal(emitted.length, 2);
  assert.equal(
    video.videoWidth,
    256,
    "the descriptors of the stream still stand",
  );
  void held;
});

test("a vertical console from Play keeps the game's shape at the window's width", async () => {
  const page = load({
    manual: true,
    innerWidth: 400,
    innerHeight: 800,
    search: "?platform=nds",
    answers: {
      "/_astralemu/systems.json": JSON.stringify(REAL),
      "api/hosts": hosts({ host_id: 1, paired: "Paired" }),
      "api/apps?host_id=1": apps("Steam Big Picture"),
    },
  });
  await flush();
  // An upright DS fills the width at its own 2:3 shape, inside the window.
  assert.deepEqual(page.displays[0].body, { width: 600, height: 900 });
  assert.match(
    page.opened[0],
    /videoSizeCustom.width=600&videoSizeCustom.height=900/,
  );
  assert.match(page.opened[0], /platform=nds/);
});

test("a touch on a stream without a picture is nobody's", async () => {
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=500&videoSizeCustom.height=700&platform=nds",
    innerWidth: 500,
    innerHeight: 900,
    manual: true,
    video: null,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  const touch = {
    clientX: 250,
    clientY: 500,
    preventDefault: () => {},
    stopImmediatePropagation: () => {},
    changedTouches: [{ identifier: 1, clientX: 250, clientY: 500 }],
    target: { closest: () => null },
  };
  assert.doesNotThrow(() => page.handlers.touchstart(touch));
});

test("a console without pointer zones leaves the touch to the bridge", async () => {
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    videoWidth: 256,
    videoHeight: 384,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700 }),
    closest: () => null,
    dispatchEvent: (event) => emitted.push(event),
  };
  const emitted = [];
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=500&videoSizeCustom.height=700&platform=gb",
    innerWidth: 500,
    innerHeight: 900,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  page.handlers.touchstart({
    clientX: 250,
    clientY: 500,
    preventDefault: () => {},
    stopImmediatePropagation: () => {},
    changedTouches: [{ identifier: 1, clientX: 250, clientY: 500 }],
    target: video,
  });
  assert.deepEqual(emitted, [], "gb is not a pointer console");
});

test("a pointer console with no white zone takes the touch anywhere on the game", async () => {
  const emitted = [];
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    // No decode size yet: the stream's own proportions stand in.
    videoWidth: 0,
    videoHeight: 0,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700 }),
    closest: () => null,
    dispatchEvent: (event) => emitted.push(event),
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=500&videoSizeCustom.height=700&platform=ngc",
    innerWidth: 500,
    innerHeight: 900,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  page.handlers.touchstart({
    clientX: 250,
    clientY: 400,
    preventDefault: () => {},
    stopImmediatePropagation: () => {},
    changedTouches: [{ identifier: 1, clientX: 250, clientY: 400 }],
    target: video,
  });
  assert.deepEqual(
    emitted.map((event) => event.type),
    ["mousemove", "mousedown"],
  );
  assert.equal(emitted[0].clientX, 250);
  assert.equal(emitted[0].clientY, 400);
});

test("the touch press works without the browser's MouseEvent too", async () => {
  const emitted = [];
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    videoWidth: 640,
    videoHeight: 480,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700 }),
    closest: () => null,
    dispatchEvent: (event) => emitted.push(event),
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=500&videoSizeCustom.height=700&platform=ngc",
    innerWidth: 500,
    innerHeight: 900,
    video,
    manual: true,
    mouseEvent: false,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  page.handlers.touchstart({
    clientX: 250,
    clientY: 400,
    preventDefault: () => {},
    stopImmediatePropagation: () => {},
    changedTouches: [{ identifier: 1, clientX: 250, clientY: 400 }],
    target: video,
  });
  assert.deepEqual(
    emitted.map((event) => event.type),
    ["mousemove", "mousedown"],
  );
});

test("the pad redraw follows a real browser event", async () => {
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    videoWidth: 256,
    videoHeight: 384,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700 }),
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=500&videoSizeCustom.height=700&platform=nds",
    innerWidth: 500,
    innerHeight: 900,
    video,
    manual: true,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  assert.ok(page.layoutEvents.length >= 1, "the pad hears the redraw");
  assert.ok(
    page.layoutEvents.at(-1) instanceof page.eventCtor,
    "a proper Event leaves for the pad",
  );
  assert.equal(page.layoutEvents.at(-1).type, "astralemu-layout");
});

test("the pad redraw goes out even without the browser's Event", async () => {
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    videoWidth: 256,
    videoHeight: 384,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 700 }),
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSizeCustom.width=500&videoSizeCustom.height=700&platform=nds",
    innerWidth: 500,
    innerHeight: 900,
    video,
    manual: true,
    layoutEvent: false,
    answers: { "/_astralemu/systems.json": JSON.stringify(REAL) },
  });
  await flush();
  page.timers.forEach((timer) => timer.fn());
  assert.ok(page.layoutEvents.length >= 1, "the pad still hears the redraw");
  assert.equal(page.layoutEvents.at(-1).type, "astralemu-layout");
  assert.equal(
    page.layoutEvents.at(-1) instanceof page.eventCtor,
    false,
    "the plain event a browser without the constructor takes",
  );
});
