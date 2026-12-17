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
  var ENTRY = "[data-astralemu-nav]";
  var FRAMED = "astralemu-framed";
  var REVEAL = "astralemu-reveal";
  var ALLOW =
    "fullscreen; gamepad; microphone; autoplay; clipboard-read; clipboard-write; " +
    "pointer-lock; keyboard-map";
  var TABS = {
    "/steam": { title: "Steam", page: "/steampage/", cover: true },
    "/access": { title: "Access", page: "/accesspage/" },
  };
  // The longest the loading cover may hide the frame: past it, whatever the
  // bridge shows (its errors included) is given back.
  var COVER_MAX = 40000;
  var busy = false;
  var coverTimer = 0;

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
  // On a card RomM's own Play is the default size, icon only: so is ours.
  function playButton(model, romId, onCard) {
    var button = document.createElement("button");
    var size = /r-game-btn--(?:x-small|small|default|large|x-large)\b/.exec(
      model.className,
    );
    button.className = [
      "r-game-btn",
      onCard || !size ? "r-game-btn--default" : size[0],
      "r-game-btn--emphasized",
      "r-game-btn--action-play",
      onCard ? "" : "r-game-btn--labelled",
    ]
      .filter(Boolean)
      .join(" ");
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
    if (!onCard) {
      button.appendChild(label);
    }
    button.addEventListener("click", function (event) {
      // On a card the button sits inside RomM's own link to the game page.
      if (event && event.preventDefault) {
        event.preventDefault();
        event.stopPropagation();
      }
      launch(button.getAttribute(MARK));
    });
    return button;
  }

  // RomM puts a Play button on the hover of a card only for the platforms it
  // can run in the browser. Every other card gets ours, so every game plays on
  // the server; a card that has its own (RomM routes it to the player, which
  // takeOver already turns into the same launch) keeps it and loses ours. RomM
  // reuses card elements while scrolling, so the id is read again each pass.
  function cards() {
    Array.from(document.querySelectorAll(".r-gc")).forEach(function (card) {
      var romId = card.getAttribute("data-rom-id");
      var center = card.querySelector(".r-gc__overlay-center");
      var model = card.querySelector(".r-game-btn");
      if (!center || !model || !romId) {
        return;
      }
      var added = center.querySelector("[" + MARK + "]");
      var own = Array.from(
        center.querySelectorAll(
          ".r-game-btn--action-play, .r-game-btn--action-stream",
        ),
      ).some(function (button) {
        return button !== added;
      });
      if (own && added) {
        added.remove();
      } else if (!own && added) {
        added.setAttribute(MARK, romId);
      } else if (!own) {
        center.appendChild(playButton(model, romId, true));
      }
    });
  }

  function complete() {
    cards();
    var match = window.location.pathname.match(GAME);
    var bar = document.querySelector(".game-actions");
    // Only this page's own button: the ones on the cards belong to cards().
    var added = bar ? bar.querySelector("[" + MARK + "]") : null;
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
  }

  // The header carries the way out of the picture: fullscreen on the whole
  // page, which is what the frame covers. It comes and goes with the frame.
  // It joins the row of the header's right-hand cluster: a child of the bar
  // itself is laid out below the row, outside the bar's hidden strip, and
  // stays over the top of the frame where it takes the pointer of the edge
  // that brings the header back (measured on RomM 5.5.2).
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
    var cluster = bar.querySelector(".r-nav__right");
    if (cluster) {
      cluster.insertBefore(button, cluster.firstChild);
    } else {
      bar.appendChild(button);
    }
    return button;
  }

  // The loading cover belongs to the page, not to the frame: the frame loads
  // again whenever the stream restarts, and a cover inside it would flash.
  // The framed page tells when its picture runs or restarts.
  function cover(on) {
    var box = document.getElementById("astralemu-loading");
    window.clearTimeout(coverTimer);
    if (!box) {
      return;
    }
    box.hidden = !on;
    if (on) {
      coverTimer = window.setTimeout(function () {
        box.hidden = true;
      }, COVER_MAX);
    }
  }

  window.addEventListener("message", function (event) {
    var data = event.origin === window.location.origin ? event.data : null;
    if (
      data &&
      (data.astralemu === "loading" || data.astralemu === "picture")
    ) {
      cover(data.astralemu === "loading");
    }
  });

  function reveal(shown) {
    document.documentElement.classList.toggle(REVEAL, shown);
  }

  // The pointer leaving the header hides it again, wherever it goes. The frame
  // begins at the header's own bottom edge, so its entry cannot tell "back to
  // the game" from "reaching for the menu": measured in Chromium, the crossing
  // enters the frame at clientY equal to the header's height. That equality is
  // the normal way down, so the header follows the pointer, not a coordinate.
  function followPointer(bar) {
    if (bar.astralemuFollows) {
      return;
    }
    bar.astralemuFollows = true;
    bar.addEventListener("pointerleave", function () {
      reveal(false);
    });
  }

  // The header hides over the frame and comes back at the top edge. Keyboard and
  // gamepad input go to whatever has the focus: give it to the frame.
  // The bridge's own mouse setting. Its default, "follow", sends absolute
  // positions, and Sunshine's absolute handling does not move the pointer on
  // this session (upstream Sunshine issue 3696); "relative" is what Moonlight
  // itself does and what the bridge author recommends (issue 80). Set here,
  // before the framed page starts, because the bridge reads its settings at
  // startup; touch devices keep the bridge's own absolute mode.
  function relativeMouse() {
    try {
      if ((window.navigator || {}).maxTouchPoints > 0) {
        return;
      }
      var saved = JSON.parse(window.localStorage.getItem("mlSettings") || "{}");
      if (saved.mouseMode === "relative") {
        return;
      }
      saved.mouseMode = "relative";
      window.localStorage.setItem("mlSettings", JSON.stringify(saved));
    } catch {
      // Storage refused (private mode): the bridge keeps its own default.
    }
  }

  function frame(path) {
    relativeMouse();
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
    if (TABS[path].cover) {
      var veil = document.createElement("div");
      veil.id = "astralemu-loading";
      veil.setAttribute("role", "status");
      veil.setAttribute("aria-label", "Loading");
      box.appendChild(veil);
    }
    box.appendChild(edge);
    return box;
  }

  // Changes the page only when something is due, so that it does not feed the
  // observer that calls it.
  // One fullscreen button while a frame is open, whatever RomM does to its
  // header: moving from one frame to another, or a header drawn again, must
  // neither duplicate it nor lose it.
  function syncFullscreen(bar, due) {
    var buttons = Array.from(
      document.querySelectorAll("#astralemu-fullscreen"),
    );
    var keep = due && bar ? buttons.shift() : null;
    buttons.forEach(function (button) {
      button.remove();
    });
    if (due && bar && !keep) {
      fullscreenButton(bar);
    }
  }

  function show() {
    var path = current();
    var box = document.getElementById("astralemu-frame");
    var bar = document.querySelector(".r-nav-bar");
    // No header means no RomM session yet (login page): nothing to frame.
    var due = TABS[path] && bar ? path : null;
    if (bar) {
      followPointer(bar);
    }
    syncFullscreen(bar, due);
    if ((box ? box.getAttribute("data-path") : null) === due) {
      return;
    }
    if (box) {
      box.remove();
    }
    if (due) {
      document.body.appendChild(frame(due));
      cover(Boolean(TABS[due].cover));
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
