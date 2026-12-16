// Single sign-on of the front door: the visitor proves a RomM session, the door
// opens the matching session on the desktop web UI (SHUI) on their behalf.
// Credentials stay in the environment of this container, never in a page.
function moonlightUser() {
  return process.env.MOONLIGHT_USER || "";
}

function cookiePairs(headers) {
  return (headers["Set-Cookie"] || [])
    .map(function (c) {
      return c.split(";")[0];
    })
    .join("; ");
}

async function sso(r) {
  const password = process.env.SHUI_PASSWORD;
  if (!password) {
    r.return(503, "SHUI_PASSWORD is not set on the front door\n");
    return;
  }
  const form = await r.subrequest("/_shui_form");
  const csrf = /name="csrf" value="([^"]+)"/.exec(form.responseText || "");
  if (form.status !== 200 || !csrf) {
    r.return(502, "the desktop web UI did not serve its sign-in form\n");
    return;
  }
  r.variables.shui_form_cookie = cookiePairs(form.headersOut);
  const body = [
    ["csrf", csrf[1]],
    ["next", "/"],
    ["username", process.env.SHUI_USERNAME || "steamheadless"],
    ["password", password],
  ]
    .map(function (pair) {
      return pair[0] + "=" + encodeURIComponent(pair[1]);
    })
    .join("&");
  const login = await r.subrequest("/_shui_login", { method: "POST", body });
  const session = login.headersOut["Set-Cookie"];
  if (login.status >= 400 || !session) {
    r.error(
      "desktop sign-in refused: " +
        login.status +
        " " +
        String(login.responseText || "").trim(),
    );
    r.return(502, "the desktop web UI refused the sign-in\n");
    return;
  }
  r.headersOut["Set-Cookie"] = session;
  r.headersOut["Cache-Control"] = "no-store";
  r.return(302, "/access/");
}

// The UI forbids <base>, which its router needs to live under /access/.
function allowBase(r) {
  const csp = r.headersOut["Content-Security-Policy"];
  if (csp) {
    r.headersOut["Content-Security-Policy"] = String(csp).replace(
      "base-uri 'none'",
      "base-uri 'self'",
    );
  }
}

export default { sso, allowBase, moonlightUser };
