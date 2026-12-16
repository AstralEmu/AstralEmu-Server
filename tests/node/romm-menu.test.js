"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { makeObserver, runScript } = require("./support");

const SCRIPT = path.join(
  __dirname,
  "..",
  "..",
  "docker",
  "nginx",
  "romm-nav.js",
);
const MARK = "data-astralemu-nav";

// The part of RomM's menu the script reads: a control holding its links, each
// with an icon and a label.
function makeLink(classes) {
  const parts = {
    ".r-segmented-control__label": { textContent: "Search" },
    ".mdi": { className: "r-icon mdi mdi-magnify" },
  };
  const link = {
    parts,
    classes: new Set(classes),
    attributes: {},
    classList: {
      remove: (...names) => names.forEach((name) => link.classes.delete(name)),
    },
    removeAttribute(name) {
      delete link.attributes[name];
    },
    setAttribute(name, value) {
      link.attributes[name] = value;
    },
    querySelector: (selector) => parts[selector],
    cloneNode() {
      const copy = makeLink([...link.classes]);
      Object.assign(copy.attributes, link.attributes);
      return copy;
    },
  };
  return link;
}

function makeMenu() {
  const model = makeLink([
    "router-link-active",
    "r-segmented-control__btn",
    "r-segmented-control__btn--active",
  ]);
  model.attributes["aria-current"] = "page";
  const menu = {
    children: [model],
    querySelector: () =>
      menu.children.find((child) => MARK in child.attributes) || null,
    appendChild(child) {
      menu.children.push(child);
    },
  };
  model.parentNode = menu;
  return { menu, model };
}

function setup(model) {
  const document = { documentElement: {}, querySelector: () => model };
  const { FakeMutationObserver, instances } = makeObserver();
  runScript(SCRIPT, { document, MutationObserver: FakeMutationObserver });
  return { document, instances };
}

test("adds the two entries to RomM's menu", () => {
  const { menu, model } = makeMenu();
  const { document, instances } = setup(model);
  const added = menu.children.slice(1);
  assert.deepEqual(
    added.map((link) => [
      link.parts[".r-segmented-control__label"].textContent,
      link.attributes.href,
      link.parts[".mdi"].className,
    ]),
    [
      ["Steam", "/steam/", "r-icon mdi mdi-gamepad-variant-outline"],
      ["Access", "/access/", "r-icon mdi mdi-monitor"],
    ],
  );
  for (const link of added) {
    assert.deepEqual([...link.classes], ["r-segmented-control__btn"]);
    assert.equal(link.attributes["aria-current"], undefined);
  }
  assert.equal(instances.length, 1);
  assert.equal(instances[0].target, document.documentElement);
  assert.deepEqual(instances[0].options, { childList: true, subtree: true });
});

test("does not add the entries twice", () => {
  const { menu, model } = makeMenu();
  const { instances } = setup(model);
  instances[0].callback();
  assert.equal(menu.children.length, 3);
});

test("does nothing without the menu", () => {
  const { instances } = setup(null);
  instances[0].callback();
  assert.equal(instances.length, 1);
});

test("adds the entries again when the menu is rebuilt", () => {
  const { menu, model } = makeMenu();
  const { instances } = setup(model);
  menu.children.length = 1;
  instances[0].callback();
  assert.equal(menu.children.length, 3);
});
