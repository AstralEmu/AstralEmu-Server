"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { makeDocument, makeObserver, runScript } = require("./support");

const SCRIPT = path.join(
  __dirname,
  "..",
  "..",
  "docker",
  "nginx",
  "romm-nav.js",
);

function setup(withBody) {
  const { document } = makeDocument({ withBody });
  const { FakeMutationObserver, instances } = makeObserver();
  runScript(SCRIPT, { document, MutationObserver: FakeMutationObserver });
  return { document, instances };
}

test("adds the two doors to the page", () => {
  const { document, instances } = setup(true);
  const box = document.getElementById("astralemu-nav");
  assert.ok(box);
  assert.equal(
    box.style.cssText,
    "position:fixed;top:12px;right:12px;z-index:2147483000;display:flex;gap:8px",
  );
  assert.deepEqual(
    box.children.map((link) => [link.tagName, link.textContent, link.href]),
    [
      ["a", "Acc\u00e8s", "/access/"],
      ["a", "Steam", "/steam/"],
    ],
  );
  assert.equal(box.parentNode, document.body);
  assert.equal(instances.length, 1);
  assert.equal(instances[0].target, document.documentElement);
  assert.deepEqual(instances[0].options, { childList: true, subtree: true });
});

test("keeps an existing box", () => {
  const { document } = makeDocument();
  const { FakeMutationObserver } = makeObserver();
  const existing = document.createElement("div");
  existing.id = "astralemu-nav";
  document.body.appendChild(existing);
  runScript(SCRIPT, { document, MutationObserver: FakeMutationObserver });
  assert.equal(document.body.children.length, 1);
  assert.equal(document.getElementById("astralemu-nav"), existing);
});

test("does nothing without a body", () => {
  const { document, instances } = setup(false);
  assert.equal(document.body, null);
  assert.equal(document.getElementById("astralemu-nav"), null);
  instances[0].callback();
  assert.equal(document.getElementById("astralemu-nav"), null);
});

test("rebuilds the box when the page removes it", () => {
  const { document, instances } = setup(true);
  document.getElementById("astralemu-nav").remove();
  instances[0].callback();
  assert.ok(document.getElementById("astralemu-nav"));
});
