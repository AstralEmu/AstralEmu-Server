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
    // The console travels to the stream page: it decides the game's shape.
    assert.equal(
      frame(page).querySelector("[src]").attributes.src,
      "/steampage/?platform=snes",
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

test("a game with no platform slug streams at the window's size", async () => {
  const page = romm({
    pathname: "/rom/5/ejs",
    parts: [header(), main()],
    routes: {
      ...ROM,
      "/api/roms/5": { body: { fs_name: "a.bin" } },
    },
  });
  await flush();
  const source = frame(page).querySelector("[src]").attributes.src;
  assert.equal(source, "/steampage/");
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
  // Play, RomM's own button and Netplay, each once.
  assert.equal(bar.children.length, 3);
  assert.equal(bar.querySelectorAll("#astralemu-netplay").length, 1);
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
  // RomM's own button, Play and Netplay.
  assert.equal(bar.children.length, 3);
  assert.equal(bar.querySelectorAll("#astralemu-netplay").length, 1);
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
  for (const feature of [
    "fullscreen",
    "gamepad",
    "microphone",
    "autoplay",
    "pointer-lock",
    "keyboard-map",
  ]) {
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

test("a touch device keeps the bridge's own mouse mode", () => {
  const page = romm({ parts: [header(), main()], routes: ROM });
  page.window.navigator.maxTouchPoints = 2;
  page.window.history.pushState({}, "", "/steam");
  assert.equal(page.window.localStorage.getItem("mlSettings"), null);
});

test("a window without a navigator still opens the tab", () => {
  const page = romm({ parts: [header(), main()], routes: ROM });
  page.window.navigator = undefined;
  page.window.history.pushState({}, "", "/steam");
  assert.ok(frame(page));
});

test("a storage that refuses changes does not break the tab", () => {
  const page = romm({ parts: [header(), main()], routes: ROM });
  page.window.localStorage.getItem = () => {
    throw new Error("refused");
  };
  page.window.history.pushState({}, "", "/steam");
  assert.ok(frame(page));
});

test("the stream tab leaves the bridge's mouse mode alone", () => {
  const page = romm({ parts: [header(), main()], routes: ROM });
  page.window.history.pushState({}, "", "/steam");
  assert.ok(frame(page));
  assert.equal(page.window.localStorage.getItem("mlSettings"), null);
});

test("the header stays while the pointer is still on it", () => {
  const bar = header();
  bar.offsetHeight = 64;
  const page = romm({ pathname: "/steam", parts: [bar, main()] });
  const box = frame(page);
  const inner = box.children[0];
  const edge = box.children[2];
  edge.fire("pointerenter");
  assert.ok(page.html.classList.contains("astralemu-reveal"));
  inner.fire("pointerenter", { clientY: 12 });
  assert.ok(page.html.classList.contains("astralemu-reveal"));
  inner.fire("pointerenter", { clientY: 400 });
  assert.ok(!page.html.classList.contains("astralemu-reveal"));
  // A header gone by the time the pointer enters can no longer hold it open.
  edge.fire("pointerenter");
  bar.remove();
  inner.fire("pointerenter", { clientY: 5 });
  assert.ok(!page.html.classList.contains("astralemu-reveal"));
});

test("the header goes when the pointer leaves it", () => {
  const bar = header();
  bar.offsetHeight = 64;
  const page = romm({ pathname: "/steam", parts: [bar, main()] });
  const box = frame(page);
  const inner = box.children[0];
  const edge = box.children[2];
  edge.fire("pointerenter");
  assert.ok(page.html.classList.contains("astralemu-reveal"));
  // The normal way down crosses into the frame at the header's own bottom edge,
  // where the frame reports clientY equal to the header's height (measured in
  // Chromium); that alone must not keep the header over the game.
  inner.fire("pointerenter", { clientY: 64 });
  assert.ok(page.html.classList.contains("astralemu-reveal"));
  bar.fire("pointerleave", {});
  assert.ok(!page.html.classList.contains("astralemu-reveal"));
  // One listener, however many times RomM redraws its header.
  page.mutate();
  page.mutate();
  assert.equal(bar.listeners.pointerleave.length, 1);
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

const buttons = (bar) => bar.querySelectorAll("#astralemu-fullscreen");

test("the fullscreen entry sits in the header's own row, never under it", () => {
  const user = element("div", { class: "r-menu" });
  const cluster = element("div", { class: "r-nav__right" }, [user]);
  const bar = element("header", { class: "r-nav-bar" }, [
    element("nav", { class: "r-nav" }, [cluster]),
  ]);
  romm({ pathname: "/steam", parts: [bar, main()] });
  const [button] = buttons(bar);
  assert.equal(button.parentNode, cluster);
  assert.equal(cluster.children[0], button);
  assert.equal(cluster.children[1], user);
  assert.ok(!bar.children.includes(button));
});

test("the fullscreen entry is never doubled, nor lost", () => {
  const bar = header();
  const page = romm({ pathname: "/steam", parts: [bar, main()] });
  page.window.history.pushState({}, "", "/access");
  page.window.history.pushState({}, "", "/steam");
  page.mutate();
  assert.equal(buttons(bar).length, 1);
  bar.appendChild(element("button", { id: "astralemu-fullscreen" }));
  page.mutate();
  assert.equal(buttons(bar).length, 1);
  buttons(bar)[0].remove();
  page.mutate();
  assert.equal(buttons(bar).length, 1);
  page.window.history.pushState({}, "", "/search");
  assert.equal(buttons(bar).length, 0);
  const stray = element("button", { id: "astralemu-fullscreen" });
  page.body.appendChild(stray);
  page.mutate();
  assert.equal(buttons(page.body).length, 0);
});

const card = (id, ...centre) =>
  element("a", { class: "r-gc", "data-rom-id": id }, [
    element("div", { class: "r-gc__overlay" }, [
      element("div", { class: "r-gc__overlay-center" }, centre),
      element("div", { class: "r-gc__overlay-bottom" }, [
        element("button", {
          class: "r-game-btn r-game-btn--small",
          "data-v-9": "",
        }),
      ]),
    ]),
  ]);
const centre = (one) => one.querySelector(".r-gc__overlay-center");
const added = (one) => one.querySelector("[data-astralemu-play]");

test("the Steam tab is covered until its picture runs, the Access tab never", () => {
  const veil = (page) => page.document.getElementById("astralemu-loading");
  const steam = romm({ parts: [header(), main()], pathname: "/steam" });
  const cover = veil(steam);
  assert.equal(frame(steam).children[1], cover);
  assert.equal(cover.hidden, false);
  assert.equal(steam.window.timers[0].ms, 40000);
  const send = (data, origin = "http://romm.test") =>
    steam.window.fire("message", { origin, data });
  send({ astralemu: "picture" });
  assert.equal(cover.hidden, true);
  // A restart of the stream covers the frame again, with its own limit.
  send({ astralemu: "loading" });
  assert.equal(cover.hidden, false);
  assert.equal(steam.window.timers.length, 2);
  assert.equal(steam.window.timers[0].cleared, true);
  // Messages of another origin, or about something else, change nothing.
  send({ astralemu: "picture" }, "http://other.test");
  send({ astralemu: "other" });
  send(null);
  assert.equal(cover.hidden, false);
  // The limit gives the frame back whatever it shows.
  steam.window.timers[1].fn();
  assert.equal(cover.hidden, true);

  const access = romm({ parts: [header(), main()], pathname: "/access" });
  assert.equal(veil(access), null);
  access.window.fire("message", {
    origin: "http://romm.test",
    data: { astralemu: "picture" },
  });
  assert.equal(frame(access).children.length, 2);
});

test("every card gets a Play button on its hover, that plays on the server", async () => {
  const one = card("5");
  const page = romm({ parts: [one], routes: ROM });
  const play = added(one);
  assert.equal(centre(one).children[0], play);
  // RomM's own card Play: default size, icon only (the model here is small).
  assert.match(play.className, /r-game-btn--default r-game-btn--emphasized/);
  assert.doesNotMatch(play.className, /small|labelled/);
  assert.equal(play.children.length, 1);
  assert.equal(play.attributes["data-v-9"], "");
  let stopped = 0;
  let prevented = 0;
  play.fire("click", {
    preventDefault: () => {
      prevented += 1;
    },
    stopPropagation: () => {
      stopped += 1;
    },
  });
  assert.deepEqual([prevented, stopped], [1, 1]);
  await flush();
  assert.deepEqual(
    page.calls.map((call) => call.url),
    ["/api/roms/5", LAUNCH],
  );
  assert.equal(page.window.location.pathname, "/steam");
  page.mutate();
  assert.equal(centre(one).children.length, 1);
});

test("a recycled card follows its new game and yields to RomM's own button", () => {
  const one = card("5");
  const page = romm({ parts: [one], routes: ROM });
  one.setAttribute("data-rom-id", "9");
  page.mutate();
  assert.equal(added(one).getAttribute("data-astralemu-play"), "9");
  centre(one).appendChild(
    element("button", { class: "r-game-btn r-game-btn--action-play" }),
  );
  page.mutate();
  assert.equal(added(one), null);
  assert.equal(centre(one).children.length, 1);
  page.mutate();
  assert.equal(centre(one).children.length, 1);
});

test("a card keeps RomM's own Play button, and odd cards are left alone", () => {
  const own = card(
    "5",
    element("button", { class: "r-game-btn r-game-btn--action-stream" }),
  );
  const noId = card("");
  const bare = element("a", { class: "r-gc", "data-rom-id": "6" });
  const noButton = element("a", { class: "r-gc", "data-rom-id": "7" }, [
    element("div", { class: "r-gc__overlay-center" }),
  ]);
  romm({ parts: [own, noId, bare, noButton] });
  assert.equal(added(own), null);
  assert.equal(added(noId), null);
  assert.equal(added(bare), null);
  assert.equal(added(noButton), null);
});

// --- netplay: the room of the game -------------------------------------------

const ROOMS = "/_astralemu/rooms?game=snes%3AGame";
const netplay = (page) => page.document.getElementById("astralemu-netplay");
const panelOf = (page) =>
  page.document.getElementById("astralemu-netplay-panel");

function netplayPage(routes = {}) {
  const bar = actions("r-game-btn");
  const page = romm({
    pathname: "/rom/5",
    parts: [header(), main(), bar],
    routes: { ...ROM, [ROOMS]: { body: {} }, ...routes },
  });
  return { page, bar };
}

async function openPanel(page) {
  netplay(page).fire("click");
  await flush();
  const [, ...rest] = panelOf(page).children;
  const inputs = rest.filter((node) => node.tagName === "input");
  const [host, close] = rest.filter((node) => node.tagName === "button");
  const [nick, password, port, players] = inputs;
  return { nick, password, port, players, host, close };
}

test("a game page carries one Netplay entry, gone with the page", () => {
  const { page, bar } = netplayPage();
  const button = netplay(page);
  assert.equal(button.getAttribute("data-rom"), "5");
  page.mutate();
  assert.equal(netplay(page), button);
  page.window.history.pushState({}, "", "/rom/6");
  page.mutate();
  assert.equal(netplay(page).getAttribute("data-rom"), "6");
  assert.equal(bar.querySelectorAll("#astralemu-netplay").length, 1);
  page.window.history.pushState({}, "", "/search");
  page.mutate();
  assert.equal(netplay(page), null);
});

test("the panel hosts a room with the visitor's fields", async () => {
  const { page } = netplayPage();
  const fields = await openPanel(page);
  assert.equal(fields.port.value, "55435");
  assert.equal(fields.players.value, "4");
  fields.nick.value = "host";
  fields.password.value = "pw";
  fields.host.fire("click");
  await flush();
  const post = page.calls.find((call) => call.url === LAUNCH).options;
  assert.deepEqual(JSON.parse(post.body), {
    platform: "snes",
    file: "Game.sfc",
    netplay: {
      role: "host",
      nick: "host",
      password: "pw",
      max_players: 4,
      port: 55435,
    },
  });
  assert.equal(panelOf(page), null);
  assert.equal(page.window.location.pathname, "/steam");
  assert.match(notice(page).textContent, /room open at .*:55435/);
});

test("the panel names the hosted room, reopens once and closes", async () => {
  const { page } = netplayPage({
    "/api/roms/5": { body: { platform_slug: "snes", fs_name: "Game.sfc" } },
    [ROOMS]: { body: { "room-1": { room_name: "Co op", port: 6000 } } },
  });
  await openPanel(page);
  const fields = await openPanel(page);
  assert.equal(
    page.body.querySelectorAll("#astralemu-netplay-panel").length,
    1,
  );
  assert.match(panelOf(page).children[1].textContent, /Co op .*:6000/);
  fields.nick.value = "host";
  fields.host.fire("click");
  await flush();
  const post = page.calls.find((call) => call.url === LAUNCH).options;
  assert.equal(JSON.parse(post.body).platform, "snes");
  page.window.history.pushState({}, "", "/rom/5");
  page.mutate();
  const again = await openPanel(page);
  again.close.fire("click");
  assert.equal(panelOf(page), null);
});

const BAD_FIELDS = [
  ["nick", "two words", /nickname/],
  ["port", "80", /port/],
  ["port", "70000", /port/],
  ["port", "none", /port/],
  ["players", "1", /2 to 16/],
  ["players", "17", /2 to 16/],
  ["players", "none", /2 to 16/],
];

for (const [field, value, text] of BAD_FIELDS) {
  test(`the panel refuses ${field} "${value}" without a launch`, async () => {
    const { page } = netplayPage();
    const fields = await openPanel(page);
    fields.nick.value = "host";
    fields[field].value = value;
    fields.host.fire("click");
    await flush();
    assert.match(notice(page).textContent, text);
    assert.equal(
      page.calls.some((call) => call.url === LAUNCH),
      false,
    );
  });
}

test("netplay failures are shown", async () => {
  const unreachable = netplayPage({ [ROOMS]: { reject: new Error("down") } });
  netplay(unreachable.page).fire("click");
  await flush();
  assert.match(notice(unreachable.page).textContent, /unreachable: down/);

  const refused = netplayPage({
    [LAUNCH]: { ok: false, body: { error: "no core" } },
  });
  const fields = await openPanel(refused.page);
  fields.nick.value = "host";
  fields.host.fire("click");
  await flush();
  assert.match(notice(refused.page).textContent, /did not open: no core/);
  assert.ok(panelOf(refused.page));
});
