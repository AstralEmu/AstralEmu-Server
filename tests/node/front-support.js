"use strict";

// The slice of the DOM front.js touches: elements with attributes, classes and
// listeners, and selectors made of #id, .class and [attribute], comma separated.
const path = require("node:path");
const { runScript, flush, makeObserver, makeFetch } = require("./support");

const SCRIPT = path.join(__dirname, "..", "..", "docker", "nginx", "front.js");

function matches(node, selector) {
  return selector.split(",").some((one) => {
    const part = one.trim();
    if (part.startsWith("#")) {
      return node.attributes.id === part.slice(1);
    }
    if (part.startsWith(".")) {
      return node.classList.contains(part.slice(1));
    }
    return part.slice(1, -1) in node.attributes;
  });
}

class Node {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.listeners = {};
    this.textContent = "";
    this.focused = 0;
    const node = this;
    this.classList = {
      list: () => node.className.split(" ").filter(Boolean),
      contains: (name) => node.classList.list().includes(name),
      toggle(name, on) {
        const rest = node.classList.list().filter((c) => c !== name);
        node.className = (on ? [...rest, name] : rest).join(" ");
      },
    };
  }

  get id() {
    return this.attributes.id;
  }

  set id(value) {
    this.attributes.id = value;
  }

  get className() {
    return this.attributes.class || "";
  }

  set className(value) {
    this.attributes.class = value;
  }

  get firstChild() {
    return this.children[0] || null;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null;
  }

  getAttributeNames() {
    return Object.keys(this.attributes);
  }

  appendChild(child) {
    return this.insertBefore(child, null);
  }

  insertBefore(child, before) {
    const at = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }

  remove() {
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }

  querySelectorAll(selector) {
    return this.children.flatMap((child) => [
      ...(matches(child, selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  closest(selector) {
    if (matches(this, selector)) {
      return this;
    }
    return this.parentNode ? this.parentNode.closest(selector) : null;
  }

  addEventListener(name, handler) {
    (this.listeners[name] = this.listeners[name] || []).push(handler);
  }

  fire(name, event) {
    (this.listeners[name] || []).forEach((handler) => handler(event));
  }

  focus() {
    this.focused += 1;
  }
}

function element(tagName, attributes = {}, children = []) {
  const node = new Node(tagName);
  Object.entries(attributes).forEach(([k, v]) => node.setAttribute(k, v));
  children.forEach((child) => node.appendChild(child));
  return node;
}

// A RomM page at `pathname`, with the given parts in its body.
function romm(options = {}) {
  const {
    pathname = "/",
    readyState = "complete",
    parts = [],
    routes = {},
    state = null,
  } = options;
  const html = element("html");
  const body = html.appendChild(element("body"));
  parts.forEach((part) => body.appendChild(part));
  const document = new Node("#document");
  Object.assign(document, {
    readyState,
    documentElement: html,
    body,
    title: "RomM",
    createElement: (tagName) => element(tagName),
    getElementById: (id) => html.querySelector("#" + id),
    querySelector: (selector) => html.querySelector(selector),
    querySelectorAll: (selector) => html.querySelectorAll(selector),
  });
  const moves = [];
  const window = new Node("#window");
  window.location = { pathname, origin: "http://romm.test" };
  window.navigator = { maxTouchPoints: 0 };
  const store = {};
  window.localStorage = {
    getItem: (name) => (name in store ? store[name] : null),
    setItem: (name, value) => {
      store[name] = String(value);
    },
  };
  window.timers = [];
  window.setTimeout = (fn, ms) => {
    window.timers.push({ fn, ms });
    return window.timers.length;
  };
  window.clearTimeout = (id) => {
    if (window.timers[id - 1]) {
      window.timers[id - 1].cleared = true;
    }
  };
  window.history = {
    state,
    pushState(next, _title, to) {
      window.history.state = next;
      window.location.pathname = to;
      moves.push(["push", to, next]);
    },
    replaceState(next, _title, to) {
      window.history.state = next;
      window.location.pathname = to;
      moves.push(["replace", to, next]);
    },
  };
  window.PopStateEvent = class {
    constructor(type, init) {
      this.type = type;
      this.state = init.state;
    }
  };
  window.dispatchEvent = (event) => window.fire(event.type, event);
  const { fetch, calls } = makeFetch(routes);
  const { FakeMutationObserver, instances } = makeObserver();
  runScript(SCRIPT, {
    window,
    document,
    fetch,
    MutationObserver: FakeMutationObserver,
  });
  const mutate = () => instances.forEach((observer) => observer.callback());
  return { window, document, html, body, calls, moves, mutate, instances };
}

module.exports = { element, romm, flush };
