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
  "shui-back.js",
);

function setup(withBody) {
  const { document } = makeDocument({ withBody });
  const { FakeMutationObserver, instances } = makeObserver();
  runScript(SCRIPT, { document, MutationObserver: FakeMutationObserver });
  return { document, instances };
}

test("adds the way home to the page", () => {
  const { document, instances } = setup(true);
  const link = document.getElementById("astralemu-back");
  assert.ok(link);
  assert.equal(link.tagName, "a");
  assert.equal(link.textContent, "Back to RomM");
  assert.equal(link.href, "/");
  assert.equal(link.parentNode, document.body);
  assert.match(link.style.cssText, /^position:fixed;top:12px;right:12px;/);
  assert.equal(instances.length, 1);
  assert.equal(instances[0].target, document.documentElement);
});

test("adds nothing inside RomM's frame", () => {
  const { document } = makeDocument();
  const { FakeMutationObserver } = makeObserver();
  runScript(SCRIPT, {
    document,
    MutationObserver: FakeMutationObserver,
    window: { self: {}, top: {} },
  });
  assert.equal(document.getElementById("astralemu-back"), null);
});

test("adds the way home to a top level page", () => {
  const { document } = makeDocument();
  const { FakeMutationObserver } = makeObserver();
  const window = {};
  window.self = window.top = window;
  runScript(SCRIPT, {
    document,
    MutationObserver: FakeMutationObserver,
    window,
  });
  assert.ok(document.getElementById("astralemu-back"));
});

test("keeps an existing link", () => {
  const { document } = makeDocument();
  const { FakeMutationObserver } = makeObserver();
  const existing = document.createElement("a");
  existing.id = "astralemu-back";
  document.body.appendChild(existing);
  runScript(SCRIPT, { document, MutationObserver: FakeMutationObserver });
  assert.equal(document.getElementById("astralemu-back"), existing);
  assert.equal(document.body.children.length, 1);
});

test("does nothing without a body", () => {
  const { document, instances } = setup(false);
  assert.equal(document.body, null);
  assert.equal(document.getElementById("astralemu-back"), null);
  instances[0].callback();
  assert.equal(document.getElementById("astralemu-back"), null);
});

test("rebuilds the link when the page removes it", () => {
  const { document, instances } = setup(true);
  document.getElementById("astralemu-back").remove();
  instances[0].callback();
  assert.ok(document.getElementById("astralemu-back"));
});
