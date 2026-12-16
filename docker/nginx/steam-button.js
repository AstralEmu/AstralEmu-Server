// "Open in Steam": a button on a RomM game page that starts that game on the
// streaming box. It is served by the nginx of this stack, appended to RomM's
// own HTML by a sub_filter, so RomM itself is never modified.
//
// The mapping game file -> Steam app id is written by astralemu-shortcuts from
// Steam's own shortcut file (see /_astralemu/steam-map.json). Nothing here
// calls Steam directly: the browser opens a steam:// URL, which the desktop
// session of the streaming box receives when it is the same machine (the
// streamed desktop) or the owner's own machine when it runs Steam.
(function () {
  "use strict";

  var MAP_URL = "/_astralemu/steam-map.json";
  var mapPromise = null;

  function loadMap() {
    if (!mapPromise) {
      mapPromise = fetch(MAP_URL, { credentials: "same-origin" })
        .then(function (response) {
          return response.ok ? response.json() : {};
        })
        .catch(function () {
          return {};
        });
    }
    return mapPromise;
  }

  function currentRomId() {
    var match = window.location.pathname.match(/^\/rom\/(\d+)/);
    return match ? match[1] : null;
  }

  function appIdFor(rom, map) {
    var platform = (
      rom.platform_fs_slug ||
      rom.platform_slug ||
      ""
    ).toLowerCase();
    var fsName = rom.fs_name || "";
    var base = fsName.replace(/\/+$/, "").split("/").pop();
    var candidates = [platform + "/" + base, base, String(rom.id)];
    for (var i = 0; i < candidates.length; i += 1) {
      if (map[candidates[i]] !== undefined) {
        return map[candidates[i]];
      }
    }
    return null;
  }

  // Steam's shortcut file holds a 32-bit shortcut id; what steam:// starts a
  // non-Steam shortcut with is its 64-bit game id: the shortcut id in the high
  // word, and 0x02000000 in the low one (the type marker of a shortcut).
  // Proven on the box: 2919990727 -> 12541264677121818624 launches RetroArch
  // through the shortcut, and the same id shifted without the marker does not.
  function gameId(shortcutId) {
    return ((BigInt(shortcutId) << 32n) | 0x02000000n).toString();
  }

  function button(appId) {
    var link = document.createElement("a");
    link.href = "steam://rungameid/" + gameId(appId);
    link.textContent = "Open in Steam";
    link.setAttribute("data-astralemu-steam", String(appId));
    link.style.cssText = [
      "position:fixed",
      "right:24px",
      "bottom:24px",
      "z-index:2147483000",
      "padding:14px 22px",
      "border-radius:10px",
      "font:600 16px/1 system-ui,sans-serif",
      "color:var(--r-color-brand-on-primary)",
      "background:var(--r-color-brand-primary)",
      "text-decoration:none",
      "box-shadow:0 6px 24px rgba(0,0,0,.35)",
    ].join(";");
    return link;
  }

  // The button joins the page's action bar as one more round button, carrying
  // the classes and scoping attributes of its neighbours. It stays floating while
  // no bar is found, so a RomM release that renames it does not lose the button.
  // The page can draw or redraw the bar at any time, hence the repeated call.
  function dock(element) {
    var bar = document.querySelector(".game-actions");
    var model = bar && bar.querySelector(".r-game-btn");
    if (!model || element.parentNode === bar) {
      return;
    }
    element.className = model.className.replace(
      / ?r-game-btn--action-\S+/g,
      "",
    );
    model.getAttributeNames().forEach(function (name) {
      if (name.startsWith("data-v-")) {
        element.setAttribute(name, "");
      }
    });
    var glyph = model.querySelector(".mdi").cloneNode(true);
    glyph.className = glyph.className.replace(
      /mdi-[\w-]+/,
      "mdi-gamepad-variant-outline",
    );
    element.style.cssText = "text-decoration:none";
    element.textContent = "";
    element.appendChild(glyph);
    element.setAttribute("aria-label", "Open in Steam");
    element.setAttribute("title", "Open in Steam");
    // The spacer splits the game's actions from its ratings: stay on the
    // actions' side. Without one, this appends.
    bar.insertBefore(element, bar.querySelector(".game-actions__spacer"));
  }

  function refresh() {
    var romId = currentRomId();
    var existing = document.querySelector("[data-astralemu-steam]");
    if (!romId) {
      if (existing) {
        existing.remove();
      }
      return;
    }
    if (existing && existing.dataset.astralemuRom === romId) {
      return;
    }
    if (existing) {
      existing.remove();
    }
    Promise.all([
      loadMap(),
      fetch("/api/roms/" + romId, { credentials: "same-origin" }).then(
        function (r) {
          return r.ok ? r.json() : null;
        },
      ),
    ])
      .then(function (values) {
        var map = values[0],
          rom = values[1];
        if (!rom) {
          return;
        }
        var appId = appIdFor(rom, map);
        if (!appId) {
          return;
        }
        var element = button(appId);
        element.dataset.astralemuRom = romId;
        document.body.appendChild(element);
        dock(element);
      })
      .catch(function () {
        /* a missing map hides the button, nothing else */
      });
  }

  // RomM is a single-page app: the URL changes without a page reload.
  function watch() {
    refresh();
    var last = window.location.pathname;
    setInterval(function () {
      var docked = document.querySelector("[data-astralemu-steam]");
      if (docked && currentRomId()) {
        dock(docked);
      }
      if (window.location.pathname !== last) {
        last = window.location.pathname;
        refresh();
      }
    }, 500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", watch);
  } else {
    watch();
  }
})();
