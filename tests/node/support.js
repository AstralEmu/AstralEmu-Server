"use strict";

const fs = require("node:fs");
const vm = require("node:vm");

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.style = { cssText: "" };
    this.dataset = {};
    this.attributes = {};
    this.textContent = "";
    this.id = "";
    this.href = "";
    this.parentNode = null;
  }

  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }

  remove() {
    if (!this.parentNode) {
      return;
    }
    const at = this.parentNode.children.indexOf(this);
    if (at >= 0) {
      this.parentNode.children.splice(at, 1);
    }
    this.parentNode = null;
  }

  getAttribute(name) {
    const value = this.attributes[name];
    return value === undefined ? null : value;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
    if (name.startsWith("data-")) {
      const key = name
        .slice(5)
        .replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      this.dataset[key] = value;
    }
  }
}

function walk(node, visit) {
  if (visit(node)) {
    return node;
  }
  for (const child of node.children) {
    const hit = walk(child, visit);
    if (hit) {
      return hit;
    }
  }
  return null;
}

function makeDocument(options = {}) {
  const { withBody = true, readyState = "complete" } = options;
  const listeners = {};
  const html = new FakeElement("html");
  const body = withBody ? new FakeElement("body") : null;
  if (body) {
    html.appendChild(body);
  }
  const root = new FakeElement("div");
  root.id = "root";
  html.appendChild(root);
  const document = {
    readyState,
    documentElement: html,
    body,
    createElement: (tagName) => new FakeElement(tagName),
    addEventListener(name, handler) {
      (listeners[name] = listeners[name] || []).push(handler);
    },
    dispatch(name) {
      for (const handler of listeners[name] || []) {
        handler();
      }
    },
    getElementById(id) {
      return walk(html, (node) => node.id === id);
    },
    querySelector(selector) {
      const match = /^\[data-([a-z-]+)\]$/.exec(selector);
      if (!match) {
        return null;
      }
      const key = match[1].replace(/-([a-z])/g, (_, letter) =>
        letter.toUpperCase(),
      );
      return walk(html, (node) => node.dataset[key] !== undefined);
    },
  };
  return { document, html, body, root };
}

function makeObserver() {
  const instances = [];
  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      instances.push(this);
    }

    observe(target, options) {
      this.target = target;
      this.options = options;
    }
  }
  return { FakeMutationObserver, instances };
}

function makeIntervals() {
  const callbacks = [];
  return {
    setInterval(callback) {
      callbacks.push(callback);
      return callbacks.length;
    },
    callbacks,
  };
}

function makeFetch(routes) {
  const calls = [];
  const fetch = (url, options) => {
    calls.push({ url, options });
    const route = routes[url];
    if (route === undefined) {
      return Promise.reject(new Error("unexpected fetch: " + url));
    }
    if (route.reject) {
      return Promise.reject(route.reject);
    }
    return Promise.resolve({
      ok: route.ok !== false,
      json: () => Promise.resolve(route.body),
    });
  };
  return { fetch, calls };
}

function runScript(file, globals) {
  const code = fs.readFileSync(file, "utf8");
  return vm.runInNewContext(code, globals, { filename: file });
}

async function flush() {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function makeReact() {
  const createElement = (type, props, ...children) => {
    const merged = { ...(props || {}) };
    if (children.length === 1) {
      merged.children = children[0];
    } else if (children.length > 1) {
      merged.children = children;
    }
    return { type, props: merged };
  };
  return {
    Fragment: Symbol("Fragment"),
    useState: (initial) => [initial, () => {}],
    createElement,
  };
}

function makeDeckyFrontendLib(steps) {
  const state = {
    finds: 0,
    patches: 0,
    roots: 0,
    closeSideMenus: 0,
    factories: [],
  };
  const lib = {
    getReactRoot(element) {
      state.roots += 1;
      return element;
    },
    findInReactTree(root, predicate) {
      const step = steps[state.finds] || {};
      state.finds += 1;
      for (const probe of step.probes || []) {
        predicate(probe);
      }
      return step.result;
    },
    afterPatch(node, key, callback) {
      state.patches += 1;
      node[key] = callback(node, node[key]);
      return node;
    },
    definePlugin(factory) {
      state.factories.push(factory);
      return factory;
    },
    PanelSection: "PanelSection",
    PanelSectionRow: "PanelSectionRow",
    ButtonItem: "ButtonItem",
    Router: {
      CloseSideMenus() {
        state.closeSideMenus += 1;
      },
    },
  };
  return { lib, state };
}

module.exports = {
  FakeElement,
  makeDocument,
  makeObserver,
  makeIntervals,
  makeFetch,
  runScript,
  flush,
  makeReact,
  makeDeckyFrontendLib,
};
