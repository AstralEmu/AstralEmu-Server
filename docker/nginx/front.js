// The front door's behaviour on RomM's own pages. RomM is never modified.
//
// Play on the server: every "play" of RomM starts the game on the streaming box
// and lands on the Steam tab; a game page without a Play button gets one.
// Tabs: /steam and /access are RomM pages with the raw page framed over their
// content (the menu entries themselves come from romm-nav.js).
(function () {
  "use strict";

  var LAUNCH_URL = "/_astralemu/launch";
  var PLAYER = /^\/rom\/(\d+)\/(?:ejs|jsdos|pico8|easyrpg|ruffle|stream)\/?$/;
  var GAME = /^\/rom\/(\d+)\/?$/;
  var MARK = "data-astralemu-play";
  var NETPLAY = "astralemu-netplay";
  var NETPLAY_INPUT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
  var NETPLAY_PORT = 55435;
  var ENTRY = "[data-astralemu-nav]";
  var FRAMED = "astralemu-framed";
  var REVEAL = "astralemu-reveal";
  var ALLOW =
    "fullscreen; gamepad; microphone; autoplay; clipboard-read; clipboard-write";
  var TABS = {
    "/steam": { title: "Steam", page: "/steampage/" },
    "/access": { title: "Access", page: "/accesspage/" },
  };
  var busy = false;

  function current() {
    return window.location.pathname.replace(/\/$/, "");
  }

  // Moves inside RomM without reloading it: the entry carries the fields RomM's
  // router keeps in the history state, and popstate makes the router follow.
  function open(path, replace) {
    if (current() === path) {
      return;
    }
    var previous = window.history.state || {};
    var state = Object.assign({}, previous, {
      back: replace ? previous.back : previous.current,
      current: path,
      forward: null,
      replaced: Boolean(replace),
      position: (previous.position || 0) + (replace ? 0 : 1),
    });
    window.history[replace ? "replaceState" : "pushState"](state, "", path);
    window.dispatchEvent(
      new window.PopStateEvent("popstate", { state: state }),
    );
  }

  function notice(text, failed) {
    var box = document.getElementById("astralemu-notice");
    if (box) {
      box.remove();
    }
    if (!text) {
      return;
    }
    box = document.createElement("div");
    box.id = "astralemu-notice";
    box.setAttribute("role", failed ? "alert" : "status");
    box.textContent = text;
    if (failed) {
      var close = document.createElement("button");
      close.textContent = "Close";
      close.addEventListener("click", function () {
        box.remove();
      });
      box.appendChild(close);
    }
    document.body.appendChild(box);
  }

  function answer(response) {
    return response
      .json()
      .catch(function () {
        return {};
      })
      .then(function (body) {
        if (!response.ok) {
          throw new Error(body.error || "error " + response.status);
        }
        return body;
      });
  }

  function launch(romId) {
    if (busy) {
      return;
    }
    busy = true;
    notice("Starting the game on the server...");
    fetch("/api/roms/" + romId, { credentials: "same-origin" })
      .then(answer)
      .then(function (rom) {
        return fetch(LAUNCH_URL, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            platform: rom.platform_fs_slug || rom.platform_slug,
            file: rom.fs_name,
          }),
        }).then(answer);
      })
      .then(function () {
        notice(null);
        open("/steam");
      })
      .catch(function (error) {
        notice("The game did not start: " + error.message, true);
      })
      .then(function () {
        busy = false;
      });
  }

  // The netplay room of the game. The box hosts it (RetroArch speaks its own
  // UDP on the host network) and a native RetroArch peer joins it from its
  // own machine: this stack runs one game on the box, so a second browser
  // has no instance of its own to join with.
  function manageNetplay(match, bar) {
    var added = document.getElementById(NETPLAY);
    var romId = match && bar ? match[1] : null;
    if (added && added.getAttribute("data-rom") !== romId) {
      added.remove();
      added = null;
    }
    if (!romId) {
      return;
    }
    var button = added || document.createElement("button");
    if (!added) {
      button.id = NETPLAY;
      button.setAttribute("type", "button");
      button.setAttribute("aria-label", "Netplay");
      button.textContent = "Netplay";
      button.className =
        "r-game-btn r-game-btn--default r-game-btn--emphasized";
      button.addEventListener("click", function () {
        runNetplay(button);
      });
      bar.appendChild(button);
    }
    button.setAttribute("data-rom", romId);
  }

  function netplayFields(stem, port, players) {
    return {
      platform: stem.platform,
      file: stem.file,
      netplay: {
        role: "host",
        nick: stem.nick,
        password: stem.password,
        max_players: players,
        port: port,
      },
    };
  }

  // The panel of a game's netplay room: what is hosted right now, then the
  // fields the visitor fills to host it (nick, password, port, players).
  function runNetplay(button) {
    var romId = button.getAttribute("data-rom");
    fetch("/api/roms/" + romId, { credentials: "same-origin" })
      .then(answer)
      .then(function (rom) {
        return Promise.all([
          rom,
          fetch(
            "/_astralemu/rooms?game=" +
              encodeURIComponent(
                (rom.platform_fs_slug || rom.platform_slug) +
                  ":" +
                  rom.fs_name.replace(/\.[^./]+$/, ""),
              ),
            { credentials: "same-origin" },
          ).then(answer),
        ]);
      })
      .then(function (parts) {
        netplayPanel(parts[0], parts[1]);
      })
      .catch(function (error) {
        notice("The netplay rooms are unreachable: " + error.message, true);
      });
  }

  function netplayHost(rom, fields, panel) {
    var port = Number(fields.port.value) || 0;
    var players = Number(fields.players.value) || 0;
    if (!NETPLAY_INPUT.test(fields.nick.value)) {
      notice("The netplay nickname has characters RetroArch refuses.", true);
      return;
    }
    if (port < 1024 || port > 65535) {
      notice("The netplay port is a number between 1024 and 65535.", true);
      return;
    }
    if (players < 2 || players > 16) {
      notice("The netplay room holds 2 to 16 players.", true);
      return;
    }
    fetch(LAUNCH_URL, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        netplayFields(
          {
            platform: rom.platform_fs_slug || rom.platform_slug,
            file: rom.fs_name,
            nick: fields.nick.value,
            password: fields.password.value,
          },
          port,
          players,
        ),
      ),
    })
      .then(answer)
      .then(function () {
        notice(
          "Netplay room open at " +
            window.location.hostname +
            ":" +
            port +
            ". A RetroArch peer joins it from its own machine.",
        );
        panel.remove();
        open("/steam");
      })
      .catch(function (error) {
        notice("The netplay room did not open: " + error.message, true);
      });
  }

  function netplayPanel(rom, rooms) {
    var old = document.getElementById(NETPLAY + "-panel");
    if (old) {
      old.remove();
    }
    var panel = document.createElement("div");
    panel.id = NETPLAY + "-panel";
    var title = document.createElement("h3");
    title.textContent = "Netplay";
    panel.appendChild(title);
    var listed = Object.keys(rooms);
    if (listed.length) {
      var hosted = document.createElement("p");
      hosted.textContent =
        "A room is hosted: " +
        rooms[listed[0]].room_name +
        " (" +
        window.location.hostname +
        ":" +
        rooms[listed[0]].port +
        ")";
      panel.appendChild(hosted);
    }
    var nick = document.createElement("input");
    nick.placeholder = "Nickname";
    var password = document.createElement("input");
    password.placeholder = "Password (optional)";
    password.type = "password";
    var port = document.createElement("input");
    port.placeholder = "Port";
    port.value = String(NETPLAY_PORT);
    var players = document.createElement("input");
    players.placeholder = "Players";
    players.value = "4";
    [nick, password, port, players].forEach(function (field) {
      panel.appendChild(field);
    });
    var host = document.createElement("button");
    host.textContent = "Host the room";
    host.setAttribute("type", "button");
    host.addEventListener("click", function () {
      netplayHost(
        rom,
        { nick: nick, password: password, port: port, players: players },
        panel,
      );
    });
    var cancel = document.createElement("button");
    cancel.textContent = "Close";
    cancel.setAttribute("type", "button");
    cancel.addEventListener("click", function () {
      panel.remove();
    });
    panel.appendChild(host);
    panel.appendChild(cancel);
    document.body.appendChild(panel);
  }

  // Whatever pressed Play (button, card, list row, menu, address bar), RomM
  // goes to a player route. It goes back to the game page and the server plays.
  function takeOver() {
    var match = window.location.pathname.match(PLAYER);
    if (match) {
      open("/rom/" + match[1], true);
      launch(match[1]);
    }
  }

  // The added button wears the classes and scoping attributes of RomM's own.
  function playButton(model, romId) {
    var button = document.createElement("button");
    var size = /r-game-btn--(?:x-small|small|default|large|x-large)\b/.exec(
      model.className,
    );
    button.className = [
      "r-game-btn",
      size ? size[0] : "r-game-btn--default",
      "r-game-btn--emphasized",
      "r-game-btn--action-play",
      "r-game-btn--labelled",
    ].join(" ");
    model.getAttributeNames().forEach(function (name) {
      if (name.startsWith("data-v-")) {
        button.setAttribute(name, "");
      }
    });
    button.setAttribute("type", "button");
    button.setAttribute("aria-label", "Play");
    button.setAttribute(MARK, romId);
    var glyph = document.createElement("i");
    glyph.className = "r-icon mdi mdi-play";
    var label = document.createElement("span");
    label.className = "r-game-btn__label";
    label.textContent = "Play";
    button.appendChild(glyph);
    button.appendChild(label);
    button.addEventListener("click", function () {
      launch(romId);
    });
    return button;
  }

  function complete() {
    var match = window.location.pathname.match(GAME);
    var added = document.querySelector("[" + MARK + "]");
    var bar = document.querySelector(".game-actions");
    var own =
      bar &&
      Array.from(
        bar.querySelectorAll(
          ".r-game-btn--action-play, .r-game-btn--action-stream",
        ),
      ).some(function (button) {
        return button !== added;
      });
    var wanted = match && bar && !own ? match[1] : null;
    if (added && added.getAttribute(MARK) === wanted) {
      return;
    }
    if (added) {
      added.remove();
    }
    var model = wanted && bar.querySelector(".r-game-btn");
    if (model) {
      bar.insertBefore(playButton(model, wanted), bar.firstChild);
    }
    // Like Play, it needs a button of RomM in the bar to sit with.
    manageNetplay(match, bar && bar.querySelector(".r-game-btn") && bar);
  }

  // The header carries the way out of the picture: fullscreen on the whole
  // page, which is what the frame covers. It comes and goes with the frame.
  function fullscreenButton(bar) {
    var button = document.createElement("button");
    button.id = "astralemu-fullscreen";
    button.setAttribute("type", "button");
    button.setAttribute("aria-label", "Fullscreen");
    button.setAttribute("title", "Fullscreen");
    button.textContent = "\u26f6";
    button.addEventListener("click", function () {
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else {
        document.documentElement.requestFullscreen();
      }
    });
    bar.appendChild(button);
    return button;
  }

  function reveal(shown) {
    document.documentElement.classList.toggle(REVEAL, shown);
  }

  // The header hides over the frame and comes back at the top edge. Keyboard and
  // gamepad input go to whatever has the focus: give it to the frame.
  function frame(path) {
    var box = document.createElement("div");
    box.id = "astralemu-frame";
    box.setAttribute("data-path", path);
    var page = document.createElement("iframe");
    page.setAttribute("src", TABS[path].page);
    page.setAttribute("title", TABS[path].title);
    page.setAttribute("allow", ALLOW);
    page.setAttribute("allowfullscreen", "");
    var edge = document.createElement("div");
    edge.id = "astralemu-edge";
    // The pointer entering the frame focuses it (keyboard and gamepad input
    // follow the focus). The header only goes away once the pointer is below
    // it: entering the top band right after the edge means the visitor is
    // reaching for the header that is still sliding in.
    function into(event) {
      page.focus();
      var bar = document.querySelector(".r-nav-bar");
      var height = (bar && bar.offsetHeight) || 0;
      if (!event || event.clientY > height) {
        reveal(false);
      }
    }
    page.addEventListener("load", into);
    page.addEventListener("pointerenter", into);
    ["pointerenter", "pointerdown"].forEach(function (name) {
      edge.addEventListener(name, function () {
        reveal(true);
      });
    });
    box.appendChild(page);
    box.appendChild(edge);
    return box;
  }

  // Changes the page only when something is due, so that it does not feed the
  // observer that calls it.
  function show() {
    var path = current();
    var box = document.getElementById("astralemu-frame");
    // No header means no RomM session yet (login page): nothing to frame.
    var due = TABS[path] && document.querySelector(".r-nav-bar") ? path : null;
    if ((box ? box.getAttribute("data-path") : null) === due) {
      return;
    }
    if (box) {
      box.remove();
    }
    // One entry, never one per tab: the old button goes before the new one.
    var bar = document.querySelector(".r-nav-bar");
    var button = document.getElementById("astralemu-fullscreen");
    if (button) {
      button.remove();
    }
    if (due && bar) {
      fullscreenButton(bar);
    }
    if (due) {
      document.body.appendChild(frame(due));
      document.title = TABS[due].title;
    } else {
      reveal(false);
    }
    document.documentElement.classList.toggle(FRAMED, Boolean(due));
    // The page under the frame must not take the focus back.
    var main = document.getElementById("r-main");
    if (main) {
      main.inert = Boolean(due);
    }
    Array.from(document.querySelectorAll(ENTRY)).forEach(function (link) {
      link.classList.toggle(
        "r-segmented-control__btn--active",
        link.getAttribute("href") === due,
      );
    });
  }

  function changed() {
    takeOver();
    complete();
    show();
  }

  function start() {
    changed();
    new MutationObserver(function () {
      complete();
      show();
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  // RomM is a single-page app: its navigations only show in the history calls.
  ["pushState", "replaceState"].forEach(function (name) {
    var original = window.history[name];
    window.history[name] = function () {
      original.apply(window.history, arguments);
      changed();
    };
  });
  window.addEventListener("popstate", changed);
  // A menu entry is a copy of a link: without this it would reload the page. A
  // modified click still opens a new browser tab.
  document.addEventListener(
    "click",
    function (event) {
      var link = event.target.closest(ENTRY);
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      open(link.getAttribute("href"));
    },
    true,
  );
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
