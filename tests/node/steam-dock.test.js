"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const support = require("./support");

const SCRIPT = path.join(
  __dirname,
  "..",
  "..",
  "docker",
  "nginx",
  "steam-button.js",
);

function makeBar() {
  const glyph = {
    className: "r-icon mdi mdi-download",
    cloneNode: () => ({ className: glyph.className }),
  };
  const model = {
    className: "r-game-btn r-game-btn--large r-game-btn--action-download",
    getAttributeNames: () => ["class", "data-v-1a2b"],
    querySelector: () => glyph,
  };
  const bar = new support.FakeElement("div");
  const spacer = bar.appendChild(new support.FakeElement("div"));
  bar.querySelector = (selector) =>
    selector === ".game-actions__spacer" ? spacer : model;
  bar.insertBefore = (child, before) => {
    bar.children.splice(bar.children.indexOf(before), 0, child);
    child.parentNode = bar;
  };
  return bar;
}

async function open(bar) {
  const { document, body } = support.makeDocument();
  const own = document.querySelector.bind(document);
  const state = { bar };
  document.querySelector = (selector) =>
    selector === ".game-actions" ? state.bar : own(selector);
  const { setInterval, callbacks } = support.makeIntervals();
  const { fetch } = support.makeFetch({
    "/_astralemu/steam-map.json": { body: { 5: 123 } },
    "/api/roms/5": { body: { id: 5 } },
  });
  const window = { location: { pathname: "/rom/5" } };
  support.runScript(SCRIPT, { document, window, fetch, setInterval, BigInt });
  await support.flush();
  const link = () => own("[data-astralemu-steam]");
  return { state, body, callbacks, window, link };
}

test("puts the button in the action bar, dressed as its neighbours", async () => {
  const bar = makeBar();
  const page = await open(bar);
  const link = page.link();
  assert.equal(link.parentNode, bar);
  assert.equal(link.className, "r-game-btn r-game-btn--large");
  assert.equal(link.attributes["data-v-1a2b"], "");
  assert.equal(link.attributes["aria-label"], "Open in Steam");
  assert.equal(link.attributes.title, "Open in Steam");
  assert.equal(link.textContent, "");
  assert.equal(link.style.cssText, "text-decoration:none");
  assert.equal(
    link.children[0].className,
    "r-icon mdi mdi-gamepad-variant-outline",
  );
  page.callbacks[0]();
  assert.equal(link.children.length, 1);
  assert.equal(bar.children.indexOf(link), 0);
  assert.equal(bar.children.length, 2);
});

test("moves the floating button once the bar is drawn", async () => {
  const page = await open(null);
  assert.equal(page.link().parentNode, page.body);
  page.state.bar = makeBar();
  page.callbacks[0]();
  assert.equal(page.state.bar.children.length, 2);
  assert.equal(page.state.bar.children[0].attributes.title, "Open in Steam");
});
