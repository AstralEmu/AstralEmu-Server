"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const DOOR = path.join(__dirname, "..", "..", "docker", "nginx", "door.js");

async function load() {
  return (await import(DOOR)).default;
}

function visit(headersIn = {}, extra = {}) {
  return {
    variables: {},
    headersIn,
    headersOut: {},
    errors: [],
    return(code, body) {
      this.code = code;
      this.body = body;
    },
    error(message) {
      this.errors.push(message);
    },
    ...extra,
  };
}

function environment(t, values) {
  const before = { ...process.env };
  t.after(() => {
    process.env = before;
  });
  for (const name of [
    "MOONLIGHT_USER",
    "SUNSHINE_GAMING_APP",
    "SHUI_USERNAME",
    "SHUI_PASSWORD",
  ]) {
    delete process.env[name];
  }
  Object.assign(process.env, values);
}

test("the page is told the bridge user and the application", async (t) => {
  const door = await load();
  environment(t, {});
  assert.equal(door.moonlightUser(), "");
  assert.equal(door.gamingApp(), "Steam Big Picture");
  environment(t, { MOONLIGHT_USER: "me", SUNSHINE_GAMING_APP: 'a&"<' });
  assert.equal(door.moonlightUser(), "me");
  assert.equal(door.gamingApp(), "a&amp;&quot;&lt;");
});

test("a framed page allows this origin only", async () => {
  const door = await load();
  const bare = visit({}, { variables: { scheme: "http" } });
  door.framing(bare);
  assert.equal(
    bare.headersOut["Content-Security-Policy"],
    "frame-ancestors 'self'",
  );
  const held = visit({ "X-Forwarded-Proto": "https, http" });
  held.headersOut = {
    "Content-Security-Policy": "a; ; frame-ancestors *",
    "Set-Cookie": "s=1; Secure",
  };
  door.framing(held);
  assert.equal(
    held.headersOut["Content-Security-Policy"],
    "a; frame-ancestors 'self'",
  );
  assert.equal(held.headersOut["Set-Cookie"], "s=1; Secure");
  const plain = visit();
  plain.headersOut = { "Set-Cookie": ["s=1; Secure; Path=/"] };
  door.framing(plain);
  assert.deepEqual(plain.headersOut["Set-Cookie"], ["s=1; Path=/"]);
  const single = visit();
  single.headersOut = { "Set-Cookie": "s=1; Secure" };
  door.framing(single);
  assert.deepEqual(single.headersOut["Set-Cookie"], ["s=1"]);
});

function desktop(form, login) {
  return visit(
    {},
    {
      sent: [],
      async subrequest(address, options) {
        this.sent.push(options);
        return address === "/_shui_form" ? form : login;
      },
    },
  );
}

const FORM = {
  status: 200,
  responseText: 'name="csrf" value="t"',
  headersOut: { "Set-Cookie": ["c=1; Path=/"] },
};

test("the desktop sign-in needs a password and its form", async (t) => {
  const door = await load();
  environment(t, {});
  const none = visit();
  await door.sso(none);
  assert.equal(none.code, 503);
  environment(t, { SHUI_PASSWORD: "p" });
  for (const form of [
    { status: 500, responseText: FORM.responseText, headersOut: {} },
    { status: 200, headersOut: {} },
  ]) {
    const request = desktop(form);
    await door.sso(request);
    assert.equal(request.code, 502);
  }
});

test("the desktop sign-in hands over the session or says why", async (t) => {
  const door = await load();
  environment(t, { SHUI_PASSWORD: "p" });
  for (const login of [
    { status: 401, headersOut: { "Set-Cookie": ["s=1"] } },
    { status: 200, headersOut: {}, responseText: "no" },
  ]) {
    const request = desktop(FORM, login);
    await door.sso(request);
    assert.equal(request.code, 502);
    assert.equal(request.errors.length, 1);
  }
  const request = desktop(
    { ...FORM, headersOut: {} },
    { status: 200, headersOut: { "Set-Cookie": ["s=1; Secure"] } },
  );
  await door.sso(request);
  assert.equal(request.code, 302);
  assert.deepEqual(request.headersOut["Set-Cookie"], ["s=1"]);
  assert.match(request.sent[1].body, /username=steamheadless/);
});

async function ask(status, user, cookie) {
  const door = await load();
  const asked = [];
  globalThis.ngx = {
    fetch: async (url, options) => {
      asked.push([url, options.headers.Cookie]);
      return { status, json: async () => user };
    },
  };
  const request = {
    variables: { romm_up: "http://romm:8080" },
    headersIn: { Host: "box", Cookie: cookie },
    headersOut: {},
    return(code) {
      this.code = code;
    },
  };
  await door.account(request);
  delete globalThis.ngx;
  return { request, asked };
}

test("the door names the account of a RomM session", async () => {
  const { request, asked } = await ask(200, { id: 7 }, "s=1");
  assert.equal(request.code, 204);
  assert.equal(request.headersOut["X-Astralemu-Account"], "7");
  assert.deepEqual(asked, [["http://romm:8080/api/users/me", "s=1"]]);
});

test("the door refuses without a session or an account id", async () => {
  for (const [status, user] of [
    [401, { id: 7 }],
    [200, {}],
    [200, null],
  ]) {
    const { request, asked } = await ask(status, user);
    assert.equal(request.code, 403);
    assert.equal(asked[0][1], "");
  }
});
