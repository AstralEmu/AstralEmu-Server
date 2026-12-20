// Single sign-on of the front door: the visitor proves a RomM session, the door
// opens the matching session on the desktop web UI (SHUI) on their behalf.
// Credentials stay in the environment of this container, never in a page.
function moonlightUser() {
  return process.env.MOONLIGHT_USER || "";
}

// The bridge page is told which application to open; escaped for an attribute.
function gamingApp() {
  return (process.env.SUNSHINE_GAMING_APP || "Steam Big Picture")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

// SHUI marks its session cookie Secure. A browser on plain http drops such a
// cookie, so the visitor came back without a session and the sign-in looped.
// Without TLS the flag protects nothing (the cookie already travels in clear),
// so it is dropped only then; it stays whenever the browser reached the door
// over https, directly or through a proxy that says so.
function plain(r) {
  const seen = String(r.headersIn["X-Forwarded-Proto"] || r.variables.scheme || "");
  return seen.split(",")[0].trim().toLowerCase() !== "https";
}

function dropSecureOnPlain(r) {
  const cookie = r.headersOut["Set-Cookie"];
  if (!cookie || !plain(r)) {
    return;
  }
  const cookies = Array.isArray(cookie) ? cookie : [cookie];
  r.headersOut["Set-Cookie"] = cookies.map(function (one) {
    return String(one).replace(/;\s*secure(?=;|$)/gi, "");
  });
}

// The raw pages are framed by RomM's tabs, and by nothing else: whatever the
// upstream says about framing is replaced by "this origin only".
function framing(r) {
  const policy = r.headersOut["Content-Security-Policy"];
  const directives = String(policy || "")
    .split(";")
    .map(function (d) {
      return d.trim();
    })
    .filter(function (d) {
      return d && !/^frame-ancestors\b/i.test(d);
    });
  directives.push("frame-ancestors 'self'");
  r.headersOut["Content-Security-Policy"] = directives.join("; ");
  r.headersOut["X-Frame-Options"] = "SAMEORIGIN";
  dropSecureOnPlain(r);
}

function cookiePairs(headers) {
  return (headers["Set-Cookie"] || [])
    .map(function (c) {
      return c.split(";")[0];
    })
    .join("; ");
}

// Who the RomM session belongs to: 204 with the account id, or 403.
async function account(r) {
  const reply = await ngx.fetch(r.variables.romm_up + "/api/users/me", {
    headers: {
      Cookie: r.headersIn.Cookie || "",
      Host: r.headersIn.Host,
    },
  });
  const user = reply.status === 200 ? await reply.json() : null;
  if (!user || !Number.isInteger(user.id)) {
    r.return(403);
    return;
  }
  r.headersOut["X-Astralemu-Account"] = String(user.id);
  r.return(204);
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
  dropSecureOnPlain(r);
  r.headersOut["Cache-Control"] = "no-store";
  r.return(302, "/accesspage/");
}

export default { account, sso, moonlightUser, gamingApp, framing };
