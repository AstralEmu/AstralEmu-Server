"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const {
  makeDocument,
  makeReact,
  makeDeckyFrontendLib,
  runScript,
  flush,
} = require("./support");

const SCRIPT = path.join(
  __dirname,
  "..",
  "..",
  "docker",
  "steam",
  "rootfs",
  "usr",
  "share",
  "astralemu-decky",
  "astralemu-romm",
  "dist",
  "index.js",
);
const DEFAULT_URL = "http://127.0.0.1:8081/";
const NAV_PROBES = [
  undefined,
  {},
  { memoizedProps: { navID: "Other" } },
  { memoizedProps: { navID: "MainNavMenuContainer" } },
];

function menuItem(label, icon) {
  const props = { label, onFocus() {} };
  if (icon) {
    props.icon = icon;
  }
  return { props, type: function MenuItem() {} };
}

const INVALID_ITEMS = [
  {},
  { props: {} },
  { props: { label: "Steam" } },
  { props: { label: "Steam", onFocus() {} }, type: undefined },
];

function load(options = {}) {
  const { menuNode = null, items, api = {} } = options;
  const { document } = makeDocument();
  const react = makeReact();
  const { lib, state } = makeDeckyFrontendLib([
    { result: menuNode, probes: NAV_PROBES },
    {
      result: items,
      probes: ["not-an-array", INVALID_ITEMS, [menuItem("Steam")]],
    },
  ]);
  const logs = [];
  const opened = [];
  const window = {
    open: (url, target) => opened.push({ url, target }),
  };
  runScript(SCRIPT, {
    window,
    document,
    console: { log: (...args) => logs.push(args) },
    DFL: lib,
    SP_REACT: react,
  });
  assert.equal(state.factories.length, 1);
  const plugin = state.factories[0](api);
  return { plugin, state, document, react, logs, opened };
}

function contentButton(plugin, react) {
  const fragment = plugin.content.type();
  assert.equal(fragment.type, react.Fragment);
  const section = fragment.props.children;
  assert.equal(section.type, "PanelSection");
  assert.equal(section.props.title, "RomM");
  const row = section.props.children;
  assert.equal(row.type, "PanelSectionRow");
  return row.props.children;
}

test("does nothing when the menu root is missing", () => {
  const { plugin, logs } = load({ menuNode: null });
  assert.equal(plugin.name, "AstralEmu");
  assert.equal(plugin.titleView.type, "div");
  assert.equal(plugin.titleView.props.children, "AstralEmu");
  assert.equal(typeof plugin.onDismount, "function");
  assert.equal(logs.length, 1);
  assert.match(logs[0][4], /main menu root not found/);
  plugin.onDismount();
});

test("does nothing when the menu node has no parent component", () => {
  const { plugin, logs } = load({ menuNode: {} });
  assert.equal(logs.length, 1);
  assert.match(logs[0][4], /main menu root not found/);
  plugin.onDismount();
});

test("does nothing when the parent component has no type", () => {
  const { plugin, logs } = load({ menuNode: { return: {} } });
  assert.equal(logs.length, 1);
  plugin.onDismount();
});

test("adds the item to the menu and restores the menu on dismount", () => {
  let value;
  const orig = () => value;
  const menuReturn = { type: orig };
  const menuNode = { return: menuReturn };
  const items = [...INVALID_ITEMS, menuItem("Steam", "steam-icon")];
  const { plugin, logs } = load({ menuNode, items });

  const wrapper = menuReturn.type;
  assert.notEqual(wrapper, orig);
  const shapes = [
    undefined,
    {},
    { props: {} },
    { props: { children: {} } },
    { props: { children: { props: {} } } },
    { props: { children: { props: { children: [] } } } },
    { props: { children: { props: { children: [{}] } } } },
  ];
  for (const shape of shapes) {
    value = shape;
    assert.equal(wrapper({}), shape);
  }
  assert.equal(logs.length, shapes.length);
  assert.match(logs[0][4], /menu items not at the expected place/);

  value = { props: { children: { props: { children: [{ type: "inner" }] } } } };
  assert.equal(wrapper({}), value);
  assert.equal(value.props.children.props.children[0].type, "inner");
  assert.equal(items.length, INVALID_ITEMS.length + 2);
  assert.equal(logs.length, shapes.length + 1);
  assert.match(logs.at(-1)[4], /added to the Steam menu/);

  const added = items.at(-1);
  assert.equal(added.props.key, "astralemu-romm");
  assert.equal(added.props.label, "Retour \u00e0 RomM");
  assert.equal(added.props.useIconAsProp, true);
  assert.equal(added.props.MenuItemComponent, items[INVALID_ITEMS.length].type);
  const rendered = added.type(added.props);
  assert.equal(rendered.type, items[INVALID_ITEMS.length].type);
  assert.equal(rendered.props.label, "Retour \u00e0 RomM");
  assert.equal(rendered.props.icon.type.name, "PluginIcon");
  const svg = rendered.props.icon.type({ size: 24, style: { color: "red" } });
  assert.equal(svg.type, "svg");
  assert.equal(svg.props.width, 24);
  assert.equal(svg.props.children.type, "path");

  wrapper({});
  assert.equal(value.props.children.props.children[0].type, "inner");

  plugin.onDismount();
  assert.equal(menuReturn.type, orig);
});

test("uses the children prop when the source item has no icon", () => {
  const orig = () => ({
    props: { children: { props: { children: [{ type: "inner" }] } } },
  });
  const menuReturn = { type: orig };
  const items = [menuItem("Steam")];
  const { plugin } = load({ menuNode: { return: menuReturn }, items });
  menuReturn.type({});
  const added = items.at(-1);
  assert.equal(added.props.useIconAsProp, false);
  const rendered = added.type(added.props);
  assert.equal(rendered.props.icon, undefined);
  assert.equal(rendered.props.children.type.name, "PluginIcon");
  plugin.onDismount();
});

test("keeps an item that is already there and the alternate menu", () => {
  const orig = () => ({
    props: { children: { props: { children: [{ type: "inner" }] } } },
  });
  const alternate = { type: "alternate" };
  const menuReturn = { type: orig, alternate };
  const items = [{}, menuItem("Retour \u00e0 RomM")];
  const { plugin } = load({ menuNode: { return: menuReturn }, items });
  assert.equal(alternate.type, menuReturn.type);
  menuReturn.type({});
  assert.equal(items.length, 2);
  plugin.onDismount();
  assert.equal(menuReturn.type, orig);
  assert.equal(alternate.type, orig);
});

test("skips the menu when no item list is found", () => {
  const orig = () => ({
    props: { children: { props: { children: [{ type: "inner" }] } } },
  });
  const menuReturn = { type: orig };
  const { plugin, logs } = load({
    menuNode: { return: menuReturn },
    items: undefined,
  });
  menuReturn.type({});
  assert.equal(logs.length, 1);
  assert.match(logs[0][4], /no menu items to extend/);
  plugin.onDismount();
});

const URL_CASES = [
  [
    "the url given by the plugin",
    {
      callPluginMethod: () =>
        Promise.resolve({ result: "http://box:9000/ui/" }),
    },
    "http://box:9000/ui/",
  ],
  [
    "the default url on an empty result",
    { callPluginMethod: () => Promise.resolve({ result: "" }) },
    DEFAULT_URL,
  ],
  [
    "the default url on a missing response",
    { callPluginMethod: () => Promise.resolve(null) },
    DEFAULT_URL,
  ],
  [
    "the default url when the call fails",
    { callPluginMethod: () => Promise.reject(new Error("boom")) },
    DEFAULT_URL,
  ],
  ["the default url without the plugin method", {}, DEFAULT_URL],
];

for (const [name, api, expected] of URL_CASES) {
  test(`the content button opens ${name}`, async () => {
    const { plugin, state, react, opened } = load({ menuNode: {}, api });
    const button = contentButton(plugin, react);
    assert.equal(button.type, "ButtonItem");
    assert.equal(button.props.layout, "below");
    assert.equal(button.props.children, "Ouvrir RomM");
    button.props.onClick();
    assert.equal(state.closeSideMenus, 1);
    await flush();
    assert.deepEqual(opened, [{ url: expected, target: "_blank" }]);
  });
}
