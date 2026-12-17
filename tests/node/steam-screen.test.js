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
    display = "ok",
    frames = null,
    level: brightness = 200,
    sampling = "canvas",
    innerWidth = 1001,
    innerHeight = 600,
  } = options;
  const { document, body, html } = makeDocument();
  if (video && !video.style) {
    video.style = {};
  }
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

test("a small window change lays a turned picture out again", () => {
  const video = { readyState: 4, currentTime: 1, style: {} };
  const page = load({
    pathname: "/steampage/stream.html",
    search:
      "?hostId=3&appId=8&videoSize=custom&videoSizeCustom.width=1350" +
      "&videoSizeCustom.height=2250",
    video,
    mouseStorage: viewOf({ turn: 90, lines: 0 }),
    innerWidth: 1500,
    innerHeight: 900,
    manual: true,
  });
  page.timers.forEach((timer) => timer.fn());
  assert.equal(video.style.width, "900px");
  assert.equal(video.style.height, "1500px");
  resized(page, 1506, 904).forEach((timer) => timer.fn());
  assert.deepEqual(page.opened, [], "too small a change for a restart");
  assert.equal(video.style.width, "904px");
  assert.equal(video.style.height, "1506px");
});

const BOX = { left: 0, top: 0, width: 1500, height: 900 };

function pointed(turn, event, box = BOX) {
  const video = {
    readyState: 4,
    currentTime: 1,
    style: {},
    getBoundingClientRect: () => box,
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search: SIZED,
    video,
    mouseStorage: viewOf({ turn, lines: 0 }),
    innerWidth: 1500,
    innerHeight: 900,
    manual: true,
  });
  page.timers.forEach((timer) => timer.fn());
  ["mousemove", "mousedown", "mouseup"].forEach((name) =>
    assert.equal(typeof page.handlers[name], "function"),
  );
  page.handlers.mousemove(event);
  return event;
}

function close(actual, wanted) {
  assert.ok(Math.abs(actual - wanted) < 1e-6, actual + " is not " + wanted);
}

test("a picture turned a quarter gets its pointer mapped back", () => {
  const event = pointed(90, {
    clientX: 300,
    clientY: 450,
    movementX: 10,
    movementY: 20,
  });
  close(event.clientX, 750);
  close(event.clientY, 720);
  close(event.movementX, (20 * 1500) / 900);
  close(event.movementY, (-10 * 900) / 1500);
});

test("a picture turned the other quarter gets its pointer mapped back", () => {
  const event = pointed(270, {
    clientX: 300,
    clientY: 450,
    movementX: 10,
    movementY: 20,
  });
  close(event.clientX, 750);
  close(event.clientY, 180);
  close(event.movementX, (-20 * 1500) / 900);
  close(event.movementY, (10 * 900) / 1500);
});

test("a picture turned half gets its pointer mirrored", () => {
  const event = pointed(180, {
    clientX: 300,
    clientY: 450,
    movementX: 10,
    movementY: 20,
  });
  close(event.clientX, 1200);
  close(event.clientY, 450);
  close(event.movementX, -10);
  close(event.movementY, -20);
});

test("an event without movement maps to no movement", () => {
  const event = pointed(90, { clientX: 300, clientY: 450 });
  close(event.movementX, 0);
  close(event.movementY, 0);
});

test("an upright picture and an empty box leave the pointer alone", () => {
  const upright = pointed(0, { clientX: 300, clientY: 450, movementX: 1 });
  assert.deepEqual(upright, { clientX: 300, clientY: 450, movementX: 1 });
  const flat = pointed(
    90,
    { clientX: 300, clientY: 450 },
    { left: 0, top: 0, width: 1500, height: 0 },
  );
  assert.deepEqual(flat, { clientX: 300, clientY: 450 });
  const thin = pointed(
    90,
    { clientX: 300, clientY: 450 },
    { left: 0, top: 0, width: 0, height: 900 },
  );
  assert.deepEqual(thin, { clientX: 300, clientY: 450 });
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

const VIEW = "astralemu-view-2";
const viewOf = (choice) => storage({ [VIEW]: JSON.stringify(choice) });
const byId = (page, id) => page.body.children.find((node) => node.id === id);

test("the quarter turn lays the video out in its own shape, then turns it", () => {
  const video = { readyState: 4, currentTime: 1, style: {} };
  const page = load({
    pathname: "/steampage/stream.html",
    video,
    mouseStorage: viewOf({ turn: 90, lines: 0 }),
  });
  assert.deepEqual(video.style, {
    maxWidth: "none",
    maxHeight: "none",
    position: "fixed",
    left: "50%",
    top: "50%",
    width: "600px",
    height: "1001px",
    transform: "translate(-50%, -50%) rotate(90deg)",
  });
  assert.equal(page.document !== null, true);
});

test("a half turn keeps the window's own shape", () => {
  const video = { readyState: 4, currentTime: 1, style: {} };
  load({
    pathname: "/steampage/stream.html",
    video,
    mouseStorage: viewOf({ turn: 180, lines: 0 }),
  });
  assert.equal(video.style.width, "1001px");
  assert.equal(video.style.height, "600px");
  assert.equal(video.style.transform, "translate(-50%, -50%) rotate(180deg)");
});

test("by default a portrait window turns the picture, a landscape one does not", () => {
  const upright = { readyState: 4, currentTime: 1, style: {} };
  load({ pathname: "/steampage/stream.html", video: upright });
  assert.deepEqual(upright.style, {}, "an upright picture is left alone");
  const sideways = { readyState: 4, currentTime: 1, style: {} };
  load({
    pathname: "/steampage/stream.html",
    video: sideways,
    innerWidth: 400,
    innerHeight: 800,
  });
  assert.equal(sideways.style.transform, "translate(-50%, -50%) rotate(90deg)");
});

test("the bridge's own size cap is lifted while turned and given back after", () => {
  const video = {
    readyState: 4,
    currentTime: 1,
    style: { maxWidth: "1001px", maxHeight: "600px" },
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search: SIZED,
    video,
    mouseStorage: viewOf({ turn: 90, lines: 0 }),
  });
  assert.equal(video.style.maxWidth, "none");
  assert.equal(video.style.maxHeight, "none");
  const button = byId(page, "astralemu-rotate");
  button.click();
  button.click();
  button.click();
  assert.equal(JSON.parse(page.window.localStorage.getItem(VIEW)).turn, "auto");
  assert.equal(video.style.maxWidth, "1001px");
  assert.equal(video.style.maxHeight, "600px");
  assert.equal(video.style.transform, "");
});

test("the box renders the turned picture's shape at the chosen lines", async () => {
  const page = load({
    answers: {
      "api/hosts": hosts({ host_id: 3, paired: "Paired" }),
      "api/apps?host_id=3": apps("Steam Big Picture"),
    },
    mouseStorage: viewOf({ turn: 90, lines: 0 }),
  });
  await flush();
  assert.deepEqual(
    page.displays.map((call) => call.body),
    [{ width: 900, height: 1502 }],
  );
  const lined = load({
    answers: {
      "api/hosts": hosts({ host_id: 3, paired: "Paired" }),
      "api/apps?host_id=3": apps("Steam Big Picture"),
    },
    mouseStorage: viewOf({ turn: 0, lines: 720 }),
  });
  await flush();
  assert.deepEqual(
    lined.displays.map((call) => call.body),
    [{ width: 1202, height: 720 }],
  );
});

test("the rotation button goes to the next value and keeps it", () => {
  const video = { readyState: 4, currentTime: 1, style: {} };
  const store = storage();
  const page = load({
    pathname: "/steampage/stream.html",
    search: SIZED,
    video,
    mouseStorage: store,
  });
  const button = byId(page, "astralemu-rotate");
  assert.equal(button.attributes.title, "Rotation: auto");
  button.click();
  assert.equal(button.attributes["aria-label"], "Rotation: 0\u00b0");
  assert.equal(JSON.parse(store.data[VIEW]).turn, 0);
  assert.equal(
    video.style.transform,
    undefined,
    "an upright picture is left alone",
  );
  assert.deepEqual(page.opened, []);
  button.click();
  assert.equal(button.attributes.title, "Rotation: 90\u00b0");
  assert.equal(page.displays.length, 1, "a quarter turn swaps the box's shape");
  assert.deepEqual(page.displays[0].body, { width: 900, height: 1502 });
});

test("the resolution button restarts the stream at the new lines", async () => {
  const store = storage();
  const page = load({
    pathname: "/steampage/stream.html",
    search: SIZED,
    mouseStorage: store,
  });
  const button = byId(page, "astralemu-lines");
  assert.equal(button.attributes.title, "Resolution: window");
  button.click();
  await flush();
  assert.equal(button.attributes.title, "Resolution: 720p");
  assert.equal(JSON.parse(store.data[VIEW]).lines, 720);
  assert.deepEqual(page.displays[0].body, { width: 1202, height: 720 });
  assert.match(page.opened[0], /videoSizeCustom.height=720$/);
});

test("a choice the browser cannot read or keep leaves the defaults", () => {
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
    removeItem: () => {},
  };
  const page = load({
    pathname: "/steampage/stream.html",
    search: SIZED,
    mouseStorage: broken,
  });
  byId(page, "astralemu-rotate").click();
  assert.equal(page.errors.length, 0);
  const text = load({
    pathname: "/steampage/stream.html",
    mouseStorage: storage({ [VIEW]: "not json" }),
  });
  assert.equal(
    byId(text, "astralemu-rotate").attributes.title,
    "Rotation: auto",
  );
  const odd = load({
    pathname: "/steampage/stream.html",
    mouseStorage: viewOf({ turn: "sideways", lines: 5 }),
  });
  assert.equal(
    byId(odd, "astralemu-lines").attributes.title,
    "Resolution: window",
  );
  assert.equal(
    byId(odd, "astralemu-rotate").attributes.title,
    "Rotation: auto",
  );
});
