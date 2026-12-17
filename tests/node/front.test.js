"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { element, romm, flush } = require("./front-support");

const LAUNCH = "/_astralemu/launch";
const ROM = {
  "/api/roms/5": {
    body: { platform_fs_slug: "snes", fs_name: "Game.sfc" },
  },
  [LAUNCH]: { body: { ok: true } },
};
const header = () => element("header", { class: "r-nav-bar" });
const main = () => element("main", { id: "r-main" });
const notice = (page) => page.document.getElementById("astralemu-notice");
const frame = (page) => page.document.getElementById("astralemu-frame");

function actions(...classes) {
  return element(
    "div",
    { class: "game-actions" },
    classes.map((name) =>
      element("button", { class: name, "data-v-1a2b": "" }),
    ),
  );
}

for (const player of ["ejs", "jsdos", "pico8", "easyrpg", "ruffle", "stream"]) {
  test(`the ${player} route plays on the server, then shows the stream`, async () => {
    const page = romm({ parts: [header(), main()], routes: ROM });
    page.window.history.pushState(
      { current: "/rom/5" },
      "",
      "/rom/5/" + player,
    );
    assert.equal(page.window.location.pathname, "/rom/5");
    assert.match(notice(page).textContent, /Starting/);
    assert.equal(notice(page).getAttribute("role"), "status");
    await flush();
    assert.deepEqual(
      page.calls.map((call) => call.url),
      ["/api/roms/5", LAUNCH],
    );
    const post = page.calls[1].options;
    assert.equal(post.method, "POST");
    assert.equal(post.credentials, "same-origin");
    assert.deepEqual(post.headers, { "Content-Type": "application/json" });
    assert.deepEqual(JSON.parse(post.body), {
      platform: "snes",
      file: "Game.sfc",
    });
    assert.equal(notice(page), null);
    assert.equal(page.window.location.pathname, "/steam");
    assert.deepEqual(
      page.moves.map((move) => move.slice(0, 2)),
      [
        ["push", "/rom/5/" + player],
        ["replace", "/rom/5"],
        ["push", "/steam"],
      ],
    );
    assert.equal(
      frame(page).querySelector("[src]").attributes.src,
      "/steampage/",
    );
  });
}

test("a player address opened directly plays, once at a time", async () => {
  const page = romm({ pathname: "/rom/5/ejs", routes: ROM });
  page.window.history.replaceState({}, "", "/rom/5/ejs");
  await flush();
  assert.equal(page.calls.filter((call) => call.url === LAUNCH).length, 1);
});

test("the platform slug stands in for a missing folder slug", async () => {
  const page = romm({
    pathname: "/rom/5/ejs",
    routes: {
      ...ROM,
      "/api/roms/5": { body: { platform_slug: "gb", fs_name: "a.gb" } },
    },
  });
  await flush();
  assert.equal(JSON.parse(page.calls[1].options.body).platform, "gb");
});

const FAILURES = [
  [
    "the box's own reason",
    { ok: false, body: { error: "no emulator" } },
    "The game did not start: no emulator",
  ],
  [
    "the status without a reason",
    { ok: false, body: {} },
    "The game did not start: error undefined",
  ],
  [
    "a network failure",
    { reject: new Error("offline") },
    "The game did not start: offline",
  ],
];

for (const [name, route, text] of FAILURES) {
  test(`a launch failure shows ${name}, until closed`, async () => {
    const page = romm({
      pathname: "/rom/5/ejs",
      routes: { ...ROM, [LAUNCH]: route },
    });
    await flush();
    assert.equal(notice(page).textContent, text);
    assert.equal(notice(page).getAttribute("role"), "alert");
    assert.equal(page.window.location.pathname, "/rom/5");
    notice(page).firstChild.fire("click");
    assert.equal(notice(page), null);
  });
}

test("an answer that is not JSON reports its status", async () => {
  const page = romm({ parts: [], pathname: "/rom/5", routes: {} });
  const gateway = romm({
    pathname: "/rom/5/ejs",
    routes: {
      "/api/roms/5": {
        ok: false,
        get body() {
          return Promise.reject(new SyntaxError("html"));
        },
      },
      [LAUNCH]: { ok: false, body: {} },
    },
  });
  assert.equal(page.calls.length, 0);
  await flush();
  assert.match(notice(gateway).textContent, /did not start/);
});

test("a game page without a Play button gets one, dressed as RomM's", async () => {
  const bar = actions("r-game-btn r-game-btn--large");
  const page = romm({ pathname: "/rom/5", parts: [bar], routes: ROM });
  const added = bar.firstChild;
  assert.equal(
    added.className,
    "r-game-btn r-game-btn--large r-game-btn--emphasized " +
      "r-game-btn--action-play r-game-btn--labelled",
  );
  assert.equal(added.attributes["data-v-1a2b"], "");
  assert.equal(added.attributes["aria-label"], "Play");
  assert.equal(added.children[0].className, "r-icon mdi mdi-play");
  assert.equal(added.children[1].textContent, "Play");
  page.mutate();
  assert.equal(bar.children.length, 2);
  added.fire("click");
  added.fire("click");
  await flush();
  assert.equal(page.calls.length, 2);
  assert.equal(page.window.location.pathname, "/steam");
});

test("the added button follows the page and yields to RomM's", () => {
  const bar = actions("r-game-btn");
  const page = romm({ pathname: "/rom/5", parts: [bar], routes: ROM });
  assert.match(bar.firstChild.className, /r-game-btn--default /);
  page.window.history.pushState({}, "", "/rom/6");
  assert.equal(bar.firstChild.getAttribute("data-astralemu-play"), "6");
  assert.equal(bar.children.length, 2);
  bar.appendChild(element("a", { class: "r-game-btn--action-play" }));
  page.mutate();
  assert.equal(bar.querySelector("[data-astralemu-play]"), null);
});

test("nothing is added without a button to copy, or off a game page", () => {
  const empty = actions();
  romm({ pathname: "/rom/5", parts: [empty] });
  assert.equal(empty.children.length, 0);
  const other = actions("r-game-btn");
  romm({ pathname: "/", parts: [other] });
  assert.equal(other.children.length, 1);
});

test("each tab frames its raw page under RomM's hidden header", () => {
  const link = element("a", { "data-astralemu-nav": "", href: "/access" });
  const content = main();
  const bar = header();
  const page = romm({
    parts: [bar, content, link],
    state: { current: "/", position: 3 },
  });
  let prevented = 0;
  const click = (extra) =>
    page.document.fire("click", {
      target: link,
      preventDefault: () => {
        prevented += 1;
      },
      ...extra,
    });
  click({});
  assert.equal(prevented, 1);
  assert.deepEqual(page.moves[0][2], {
    current: "/access",
    position: 4,
    back: "/",
    forward: null,
    replaced: false,
  });
  const box = frame(page);
  const inner = box.children[0];
  const edge = box.children[1];
  assert.equal(inner.attributes.src, "/accesspage/");
  for (const feature of ["fullscreen", "gamepad", "microphone", "autoplay"]) {
    assert.ok(inner.attributes.allow.includes(feature));
  }
  assert.ok(inner.attributes.allow.includes("clipboard-write"));
  assert.equal(page.document.title, "Access");
  assert.ok(page.html.classList.contains("astralemu-framed"));
  assert.equal(content.inert, true);
  assert.ok(link.classList.contains("r-segmented-control__btn--active"));

  edge.fire("pointerenter");
  assert.ok(page.html.classList.contains("astralemu-reveal"));
  inner.fire("pointerenter");
  assert.ok(!page.html.classList.contains("astralemu-reveal"));
  edge.fire("pointerdown");
  inner.fire("load");
  assert.ok(!page.html.classList.contains("astralemu-reveal"));
  assert.equal(inner.focused, 2);

  click({});
  page.mutate();
  assert.equal(frame(page), box);
  assert.equal(page.moves.length, 1);

  page.window.history.pushState({}, "", "/steam/");
  assert.equal(frame(page).children[0].attributes.src, "/steampage/");
  assert.equal(bar.querySelectorAll("#astralemu-fullscreen").length, 1);
  page.window.history.pushState({}, "", "/access");
  assert.equal(bar.querySelectorAll("#astralemu-fullscreen").length, 1);
  page.window.history.pushState({}, "", "/search");
  assert.equal(frame(page), null);
  assert.equal(bar.querySelectorAll("#astralemu-fullscreen").length, 0);
  assert.equal(content.inert, false);
  assert.ok(!page.html.classList.contains("astralemu-framed"));
  assert.ok(!link.classList.contains("r-segmented-control__btn--active"));
});

test("the header stays while the pointer is still on it", () => {
  const bar = header();
  bar.offsetHeight = 64;
  const page = romm({ pathname: "/steam", parts: [bar, main()] });
  const box = frame(page);
  const inner = box.children[0];
  box.children[1].fire("pointerenter");
  assert.ok(page.html.classList.contains("astralemu-reveal"));
  inner.fire("pointerenter", { clientY: 12 });
  assert.ok(page.html.classList.contains("astralemu-reveal"));
  inner.fire("pointerenter", { clientY: 400 });
  assert.ok(!page.html.classList.contains("astralemu-reveal"));
});

test("modified clicks and other clicks stay with the browser", () => {
  const link = element("a", { "data-astralemu-nav": "", href: "/steam" });
  const other = element("a", { href: "/search" });
  const page = romm({ parts: [link, other] });
  const preventDefault = () => assert.fail("click taken over");
  for (const modifier of ["ctrlKey", "metaKey", "shiftKey"]) {
    page.document.fire("click", {
      target: link,
      preventDefault,
      [modifier]: true,
    });
  }
  page.document.fire("click", { target: other, preventDefault });
  assert.equal(page.moves.length, 0);
});

test("no frame before RomM shows its header, which may come late", () => {
  const page = romm({ pathname: "/steam", readyState: "loading" });
  assert.equal(page.instances.length, 0);
  page.document.fire("DOMContentLoaded");
  assert.equal(frame(page), null);
  page.body.appendChild(header());
  page.mutate();
  assert.ok(frame(page));
});

test("the header carries the fullscreen entry while a frame is open", () => {
  const bar = header();
  const page = romm({ pathname: "/steam", parts: [bar, main()] });
  const button = bar.querySelector("#astralemu-fullscreen");
  assert.ok(button);
  assert.equal(button.getAttribute("aria-label"), "Fullscreen");
  const calls = [];
  page.document.fullscreenElement = null;
  page.html.requestFullscreen = () => calls.push("enter");
  page.document.exitFullscreen = () => calls.push("exit");
  button.fire("click", {});
  page.document.fullscreenElement = page.html;
  button.fire("click", {});
  assert.deepEqual(calls, ["enter", "exit"]);
  page.window.history.pushState({}, "", "/search");
  assert.equal(bar.querySelector("#astralemu-fullscreen"), null);
});
