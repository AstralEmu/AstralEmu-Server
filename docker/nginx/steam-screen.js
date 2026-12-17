// The Moonlight bridge as a bare screen: straight into the gaming app at the
// size of this window, nothing around the picture but a fullscreen button in
// its corner. Injected by the front door into the bridge's two pages.
(function () {
  "use strict";

  var app = document.currentScript.getAttribute("data-app");
  // A resize smaller than this (device pixels) is not worth a new stream.
  var STEP = 16;
  var DEBOUNCE = 700;
  // How long the picture may take to start (polls, and the pause between).
  var POLLS = 120;
  var POLL = 250;
  var SETTLE = 600;
  // The cover also stays while the picture is black: after a session switch the
  // box rebuilds its compositor and streams black for about 16 s (measured),
  // and the viewer must not be shown that. A small sample of the frame decides.
  var SAMPLE_WIDTH = 32;
  var SAMPLE_HEIGHT = 18;
  var LIGHT = 24;
  // The viewer's own choices, kept in this browser: how the picture is turned
  // and how many lines the box renders (0 = the window's own size).
  // Versioned: a rotation stored before the automatic mode was removed must not
  // keep a viewer's picture turned after a refresh.
  var VIEW_KEY = "astralemu-view-2";
  var LINES = [0, 720, 1080, 1440, 2160];
  var TURNS = ["auto", 0, 90, 180, 270];

  // While this script decides, then while the stream connects, a loading cover
  // stands in for the bridge's own pages: its host list, redirects and
  // connection steps are not for the viewer.
  var cover = null;

  // An earlier version of this page forced the bridge into its relative mode
  // by writing {"mouseMode":"relative"} into its settings. In relative mode
  // the streamed pointer drifts from the browser's (deltas, no capture), and
  // the value outlives the code that wrote it. The bridge itself always saves
  // its whole settings object, so that lone key can only be the old seed:
  // remove it once and reload, so the bridge reads its own default (absolute,
  // which lands the pointer exactly).
  function repairMouseMode() {
    try {
      if (window.sessionStorage.getItem("astralemu-mouse-repaired")) {
        return false;
      }
      var raw = window.localStorage.getItem("mlSettings");
      var stored = raw === null ? null : JSON.parse(raw);
      var keys =
        stored && typeof stored === "object" ? Object.keys(stored) : [];
      if (keys.length === 1 && stored.mouseMode === "relative") {
        window.localStorage.removeItem("mlSettings");
        window.sessionStorage.setItem("astralemu-mouse-repaired", "1");
        window.location.reload();
        return true;
      }
    } catch {
      // A storage that refuses reads leaves the bridge's own mode alone.
    }
    return false;
  }

  // The page that frames this one keeps its own cover over the reloads.
  function tell(kind) {
    if (window.parent !== window) {
      window.parent.postMessage({ astralemu: kind }, window.location.origin);
    }
  }

  function coverOn() {
    tell("loading");
    cover = document.createElement("div");
    cover.id = "astralemu-loading";
    cover.setAttribute("role", "status");
    cover.setAttribute("aria-label", "Loading");
    document.documentElement.appendChild(cover);
  }

  function coverOff() {
    tell("picture");
    if (cover) {
      cover.remove();
      cover = null;
    }
  }

  // The page stays hidden until this script has decided what to show.
  function decide() {
    document.documentElement.classList.remove("astralemu-pending");
    document.documentElement.classList.add("astralemu-decided");
  }

  // The bridge's own page is given back: nothing to stream, so no cover either.
  function reveal() {
    decide();
    coverOff();
  }

  function lines(path) {
    return fetch(path, { credentials: "same-origin" })
      .then(function (response) {
        if (!response.ok) {
          throw new Error("error " + response.status);
        }
        return response.text();
      })
      .then(function (text) {
        return text.split("\n").filter(Boolean).map(JSON.parse);
      });
  }

  // Video dimensions are even for the encoder.
  function evenPixels(pixels) {
    return pixels - (pixels % 2);
  }

  // The window's length in device pixels.
  function even(length) {
    return evenPixels(Math.round(length * window.devicePixelRatio));
  }

  function readView() {
    var view = { lines: 0, turn: "auto" };
    try {
      var stored = JSON.parse(window.localStorage.getItem(VIEW_KEY));
      if (stored && LINES.indexOf(stored.lines) >= 0) {
        view.lines = stored.lines;
      }
      if (stored && TURNS.indexOf(stored.turn) >= 0) {
        view.turn = stored.turn;
      }
    } catch {
      // An unreadable choice leaves the defaults.
    }
    return view;
  }

  function writeView(view) {
    try {
      window.localStorage.setItem(VIEW_KEY, JSON.stringify(view));
    } catch {
      // A browser that refuses storage keeps the choice for this page only.
    }
  }

  // Automatic: a portrait window turns the (landscape) picture a quarter turn,
  // as the RomM player did for a horizontal game on a portrait screen.
  function degrees(view) {
    if (view.turn === "auto") {
      return window.innerHeight > window.innerWidth ? 90 : 0;
    }
    return view.turn;
  }

  // What the box renders: the window's shape, swapped when the picture is
  // turned a quarter, at the chosen number of lines.
  function streamSize(view) {
    var width = even(window.innerWidth);
    var height = even(window.innerHeight);
    if (degrees(view) % 180 === 90) {
      var across = width;
      width = height;
      height = across;
    }
    if (view.lines) {
      width = evenPixels(Math.round((view.lines * width) / height));
      height = view.lines;
    }
    return { width: width, height: height };
  }

  // How far the picture is turned now: the pointer is mapped back from it.
  var turned = 0;

  // The bridge turns a pointer position into a place on the picture from the
  // video's bounding box, as if the picture were upright. A turned picture
  // gets the position (and the movement, for the relative mode) it would have
  // had upright: the event's own coordinates are replaced before the bridge
  // reads them. Clockwise quarter turns: 90 sends the top edge to the right.
  function upright(angle, x, y) {
    if (angle === 90) {
      return [y, 1 - x];
    }
    if (angle === 180) {
      return [1 - x, 1 - y];
    }
    return [1 - y, x];
  }

  function uprightMove(angle, dx, dy, box) {
    if (angle === 90) {
      return [(dy * box.width) / box.height, (-dx * box.height) / box.width];
    }
    if (angle === 180) {
      return [-dx, -dy];
    }
    return [(-dy * box.width) / box.height, (dx * box.height) / box.width];
  }

  function define(event, name, value) {
    Object.defineProperty(event, name, { value: value, configurable: true });
  }

  function pointer(event) {
    if (!turned) {
      return;
    }
    // A turned picture is always a video of this page (turn() put it there).
    var box = document.querySelector("video").getBoundingClientRect();
    if (!box.width || !box.height) {
      return;
    }
    var at = upright(
      turned,
      (event.clientX - box.left) / box.width,
      (event.clientY - box.top) / box.height,
    );
    define(event, "clientX", box.left + at[0] * box.width);
    define(event, "clientY", box.top + at[1] * box.height);
    var by = uprightMove(
      turned,
      event.movementX || 0,
      event.movementY || 0,
      box,
    );
    define(event, "movementX", by[0]);
    define(event, "movementY", by[1]);
  }

  // The element is laid out in the picture's own shape, then turned, so the
  // turned picture fills the window.
  function turn(video, view) {
    var angle = degrees(view);
    turned = angle;
    var across = angle % 180 === 90;
    var set = video.style;
    // The bridge caps the video at the window size: that cap is lifted while
    // the picture is turned, and given back when it is not.
    if (!video.astralemuOwn) {
      if (!angle) {
        return;
      }
      video.astralemuOwn = { maxWidth: set.maxWidth, maxHeight: set.maxHeight };
    }
    set.maxWidth = angle ? "none" : video.astralemuOwn.maxWidth;
    set.maxHeight = angle ? "none" : video.astralemuOwn.maxHeight;
    set.position = angle ? "fixed" : "";
    set.left = angle ? "50%" : "";
    set.top = angle ? "50%" : "";
    set.width = angle
      ? (across ? window.innerHeight : window.innerWidth) + "px"
      : "";
    set.height = angle
      ? (across ? window.innerWidth : window.innerHeight) + "px"
      : "";
    set.transform = angle
      ? "translate(-50%, -50%) rotate(" + angle + "deg)"
      : "";
  }

  function streamUrl(hostId, appId, width, height) {
    return (
      "stream.html?hostId=" +
      hostId +
      "&appId=" +
      appId +
      "&videoSize=custom&videoSizeCustom.width=" +
      width +
      "&videoSizeCustom.height=" +
      height
    );
  }

  // The box's display takes the stream's size before the stream starts (see
  // astralemu-play): Sunshine would otherwise scale its capture, and its 4:4:4
  // scaler glues the picture to the bottom edge, leaving a black band on top.
  // A box that refuses is logged and the stream starts anyway.
  function open(hostId, appId, width, height) {
    return fetch("/_astralemu/display", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ width: width, height: height }),
    })
      .then(function (response) {
        if (!response.ok) {
          console.warn(
            "astralemu: the box kept its display size",
            response.status,
          );
        }
      })
      .catch(function (error) {
        console.warn("astralemu: the box kept its display size", error);
      })
      .then(function () {
        window.location.replace(streamUrl(hostId, appId, width, height));
        return true;
      });
  }

  // The host list arrives as JSON lines: the list, then one line per update.
  function paired(messages) {
    var ids = [];
    messages.forEach(function (message) {
      (message.hosts || [message]).forEach(function (host) {
        if (host.paired === "Paired" && ids.indexOf(host.host_id) < 0) {
          ids.push(host.host_id);
        }
      });
    });
    return ids;
  }

  function enter(ids) {
    if (!ids.length) {
      return false;
    }
    return lines("api/apps?host_id=" + ids[0]).then(function (messages) {
      var found = messages[0].apps.find(function (item) {
        return item.title === app;
      });
      if (found) {
        var size = streamSize(readView());
        return open(ids[0], found.app_id, size.width, size.height);
      }
      return enter(ids.slice(1));
    });
  }

  // With nothing to stream (not paired yet, host off) the bridge's own page
  // stays: that is where it gets fixed. Until that is decided the page is
  // hidden (see the stylesheet), so the bridge's own host list never flashes
  // before the picture.
  function home() {
    // A bridge that never answers must not hold the cover for ever.
    window.setTimeout(reveal, POLLS * POLL);
    lines("api/hosts")
      .then(function (messages) {
        return enter(paired(messages));
      })
      .then(function (opened) {
        if (!opened) {
          reveal();
        }
      })
      .catch(function (error) {
        console.error("astralemu: no stream to open", error);
        reveal();
      });
  }

  // The cover goes once the picture runs; a stream that never starts leaves the
  // bridge's own messages visible after a while.
  // True unless the frame is too dark to be a picture. A frame the page cannot
  // read (a tainted canvas, a refused sample) is trusted rather than hidden.
  function lit(video) {
    try {
      var canvas = document.createElement("canvas");
      canvas.width = SAMPLE_WIDTH;
      canvas.height = SAMPLE_HEIGHT;
      var context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) {
        return true;
      }
      context.drawImage(video, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
      var pixels = context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data;
      var total = 0;
      for (var at = 0; at < pixels.length; at += 4) {
        total += pixels[at] + pixels[at + 1] + pixels[at + 2];
      }
      return total / (pixels.length / 4) >= LIGHT;
    } catch {
      return true;
    }
  }

  function waitForPicture(left) {
    var video = document.querySelector("video");
    if (video && video.readyState >= 3 && video.currentTime > 0 && lit(video)) {
      turn(video, readView());
      window.setTimeout(coverOff, SETTLE);
    } else if (left > 0) {
      window.setTimeout(function () {
        waitForPicture(left - 1);
      }, POLL);
    } else {
      coverOff();
    }
  }

  // The size of a stream is fixed when it starts: a window that changed size
  // (moved to another screen, fullscreen) starts it again at the new size.
  // A window that changed by less than a restart's worth still changes the shape
  // a turned picture has to fill: `settle` lays it out again.
  function follow(settle) {
    var search = window.location.search || "";
    function field(name) {
      var found = new RegExp("[?&]" + name + "=([^&]*)").exec(search);
      return found ? found[1] : "";
    }
    // Starts the stream again when the wanted size is not the running one.
    function resize() {
      var size = streamSize(readView());
      var moved =
        Math.abs(size.width - Number(field("videoSizeCustom.width"))) >= STEP ||
        Math.abs(size.height - Number(field("videoSizeCustom.height"))) >= STEP;
      if (field("hostId") && moved) {
        tell("loading");
        open(field("hostId"), field("appId"), size.width, size.height);
      }
      return moved;
    }
    var pending = 0;
    window.addEventListener("resize", function () {
      pending += 1;
      var mine = pending;
      window.setTimeout(function () {
        if (mine === pending && !resize()) {
          settle();
        }
      }, DEBOUNCE);
    });
    return resize;
  }

  // One button per choice: each press goes to the next value and is kept.
  function chooser(id, label, symbol, values, key, describe, change) {
    var button = document.createElement("button");
    button.id = id;
    button.setAttribute("type", "button");
    button.textContent = symbol;
    function show() {
      var text = label + ": " + describe(readView()[key]);
      button.setAttribute("aria-label", text);
      button.setAttribute("title", text);
    }
    button.addEventListener("click", function () {
      var view = readView();
      view[key] = values[(values.indexOf(view[key]) + 1) % values.length];
      writeView(view);
      show();
      change(view);
    });
    show();
    document.body.appendChild(button);
  }

  function fullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else if (window.app) {
      // The bridge's own method also locks the keyboard.
      window.app.requestFullscreen();
    } else {
      document.documentElement.requestFullscreen();
    }
  }

  function bare() {
    document.documentElement.classList.add("astralemu-screen");
    decide();
    var button = document.createElement("button");
    button.id = "astralemu-fullscreen";
    button.setAttribute("type", "button");
    button.setAttribute("aria-label", "Fullscreen");
    button.setAttribute("title", "Fullscreen");
    button.textContent = "\u26f6";
    button.addEventListener("click", fullscreen);
    document.body.appendChild(button);
    function lay(view) {
      var video = document.querySelector("video");
      if (video) {
        turn(video, view);
      }
    }
    ["mousemove", "mousedown", "mouseup"].forEach(function (name) {
      window.addEventListener(name, pointer, true);
    });
    var resize = follow(function () {
      lay(readView());
    });
    function apply(view) {
      if (!resize()) {
        lay(view);
      }
    }
    chooser(
      "astralemu-rotate",
      "Rotation",
      "\u21bb",
      TURNS,
      "turn",
      function (value) {
        return value === "auto" ? value : value + "\u00b0";
      },
      apply,
    );
    chooser(
      "astralemu-lines",
      "Resolution",
      "\u25a4",
      LINES,
      "lines",
      function (value) {
        return value ? value + "p" : "window";
      },
      apply,
    );
    waitForPicture(POLLS);
  }

  // The stylesheet hides the page from the first paint; the class marks it.
  document.documentElement.classList.add("astralemu-pending");
  if (repairMouseMode()) {
    return;
  }
  coverOn();
  if (/\/stream\.html$/.test(window.location.pathname)) {
    bare();
  } else {
    home();
  }
  window.addEventListener("load", decide);
})();
