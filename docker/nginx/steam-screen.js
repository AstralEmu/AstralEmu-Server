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
  var ROTATION = "astralemu-rotation";

  // The game this page was opened for (the door's Play flow adds it), and the
  // descriptor of every platform: its native shape, copied from the RomM
  // player's own core descriptors. A page without a platform (plain /steam,
  // Steam Big Picture) keeps the window's shape and is never turned.
  var platform = (function () {
    var found = /[?&]platform=([^&]*)/.exec(window.location.search || "");
    return found ? decodeURIComponent(found[1]) : "";
  })();
  var shapes = null;
  function shape() {
    return shapes && platform ? shapes[platform] || null : null;
  }
  // A portrait window shows a horizontal game turned a quarter turn, exactly
  // as the RomM player does; every other case keeps the picture upright.
  function degrees() {
    var found = shape();
    if (!found || !found.native) {
      return 0;
    }
    if (window.innerHeight <= window.innerWidth) {
      return 0;
    }
    // The menu's rotate button flips the automatic choice, portrait only:
    // that is the only place it is offered, so the only place to undo it.
    var turned = found.native[0] > found.native[1];
    return turned !== flipped() ? 90 : 0;
  }
  function flipped() {
    try {
      return window.localStorage.getItem(ROTATION) === "1";
    } catch {
      return false;
    }
  }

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

  // Video dimensions are the window's in device pixels, even for the encoder.
  function even(length) {
    var pixels = Math.round(length * window.devicePixelRatio);
    return pixels - (pixels % 2);
  }

  // The RomM player's portrait layout: a vertical game sits at the top of a
  // tall window, leaving the bottom to the touch pad. A horizontal game the
  // player turned upright keeps the window's shape.
  function topped() {
    var found = shape();
    return (
      Boolean(
        found &&
        found.native &&
        window.innerHeight > window.innerWidth &&
        found.native[0] < found.native[1],
      ) && !degrees()
    );
  }

  // The shape the box renders: the window's; for a turned picture, the game's
  // own shape as large as the rotated window can hold it; for an upright game
  // in a tall window, the game's shape across the window's width.
  // A length already in device pixels, made even.
  function flat(length) {
    var pixels = Math.round(length);
    return pixels - (pixels % 2);
  }

  function streamSize() {
    var width = even(window.innerWidth);
    var height = even(window.innerHeight);
    var found = shape();
    if (degrees() && found && found.native[0]) {
      var ratio = found.native[1] / found.native[0];
      var across = height;
      var down = flat(across * ratio);
      if (down > width) {
        down = width;
        across = flat(down / ratio);
      }
      return { width: across, height: down };
    }
    if (topped()) {
      var tall = flat((width * found.native[1]) / found.native[0]);
      return { width: width, height: Math.min(height, tall) };
    }
    return { width: width, height: height };
  }

  function streamUrl(hostId, appId, width, height) {
    // The stream page reads the game's shape from its own address, and this
    // navigation is the only way it gets there: without the platform the
    // picture would come back upright, and the next resize would restart the
    // stream at the window's size.
    return (
      "stream.html?hostId=" +
      hostId +
      "&appId=" +
      appId +
      "&videoSize=custom&videoSizeCustom.width=" +
      width +
      "&videoSizeCustom.height=" +
      height +
      (platform ? "&platform=" + encodeURIComponent(platform) : "")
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
        var size = streamSize();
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

  // The element is laid out in the game's own shape, then turned, so the turned
  // picture fills the window; the bridge caps a video at the window's size, so
  // that cap is lifted. A window that changes shape starts the stream again at
  // the new shape (follow below), so a turn never has to be undone in place.
  // What the pad has to know of the picture's placement.
  function announce(angle) {
    var root = document.documentElement;
    var value = angle ? "1" : "0";
    if (root.getAttribute("data-astralemu-turned") !== value) {
      root.setAttribute("data-astralemu-turned", value);
      if (typeof window.dispatchEvent === "function") {
        // A plain object would be refused by a real browser: the pad only
        // hears the redraw without a proper Event.
        window.dispatchEvent(
          typeof window.Event === "function"
            ? new window.Event("astralemu-layout")
            : { type: "astralemu-layout" },
        );
      }
    }
  }

  // An upright game in a tall window: at the top, across the width.
  function top(video) {
    var found = shape();
    var set = video.style;
    var high = Math.round(
      (window.innerWidth * found.native[1]) / found.native[0],
    );
    set.position = "fixed";
    set.left = "0";
    set.top = "0";
    set.maxHeight = "none";
    set.width = window.innerWidth + "px";
    set.height = Math.min(window.innerHeight, high) + "px";
  }

  function turn(video) {
    var angle = degrees();
    announce(angle);
    if (!angle) {
      if (topped()) {
        top(video);
      }
      return;
    }
    var set = video.style;
    // The size in CSS pixels: the game's shape as large as the turned window
    // can hold it.
    var found = shape();
    var ratio = found.native[1] / found.native[0];
    var across = window.innerHeight;
    var down = Math.round(across * ratio);
    if (down > window.innerWidth) {
      down = window.innerWidth;
      across = Math.round(down / ratio);
    }
    set.maxWidth = "none";
    set.maxHeight = "none";
    set.position = "fixed";
    set.left = "50%";
    set.top = "50%";
    set.width = across + "px";
    set.height = down + "px";
    set.transform = "translate(-50%, -50%) rotate(" + angle + "deg)";
  }

  // The bridge maps a pointer position onto the picture from the video's
  // bounding box as if the picture were upright (its own
  // calcNormalizedPosition), after fitting the stream's proportions into that
  // box (its getStreamRectCorrected). On a turned picture the event's
  // coordinates are replaced before the bridge reads them: the place in the
  // game, with the same transform the RomM player applies to touch
  // coordinates, put back into the rectangle the bridge will measure.
  // Only the quarter turn exists today: a portrait window showing a horizontal
  // game. The RomM player's other angles belong to its per-user setting, which
  // this page does not offer yet.
  function upright(x, y) {
    return [y, 1 - x];
  }

  // The largest centred rectangle of the given proportions inside a box.
  function fit(box, width, height) {
    var scale = Math.min(box.width / width, box.height / height);
    return {
      left: box.left + (box.width - width * scale) / 2,
      top: box.top + (box.height - height * scale) / 2,
      width: width * scale,
      height: height * scale,
    };
  }

  // Where a client position is in the game's own frame (0 to 1 both ways), and
  // the rectangle the bridge measures positions in. Null without a picture.
  function locate(x, y) {
    var video = document.querySelector("video");
    var box = video && video.getBoundingClientRect();
    if (!box || !box.width || !box.height) {
      return null;
    }
    var stream = video.videoWidth
      ? fit(box, video.videoWidth, video.videoHeight)
      : box;
    var turned = degrees();
    var on = turned ? box : stream;
    var at = [(x - on.left) / on.width, (y - on.top) / on.height];
    return {
      video: video,
      rect: stream,
      at: turned ? upright(at[0], at[1]) : at,
    };
  }

  function pointer(event) {
    if (!degrees()) {
      return;
    }
    var found = locate(event.clientX, event.clientY);
    if (!found) {
      return;
    }
    var place = {
      clientX: found.rect.left + found.at[0] * found.rect.width,
      clientY: found.rect.top + found.at[1] * found.rect.height,
    };
    ["clientX", "clientY"].forEach(function (name) {
      Object.defineProperty(event, name, {
        value: place[name],
        configurable: true,
      });
    });
  }

  // The consoles whose games take a finger on the picture: the RomM player's
  // core types. On them a touch is the pointer at that very place, inside the
  // part of the game that takes it (its white zone, for a DS the bottom
  // screen), and held otherwise: the RomM player left it inert there too. A
  // console without a pointer zone keeps the bridge's own touch handling.
  var POINTING = ["light_gun", "dual_screen", "full_screen_pointer"];
  var WHOLE = { top: 0, bottom: 0, left: 0, right: 0 };

  function pointing() {
    var found = shape();
    return found && found.native && POINTING.indexOf(found.type) >= 0
      ? found
      : null;
  }

  // Whether a place in the stream is on the zone: the box draws the game
  // fitted and centred in the stream.
  function touchable(found) {
    var at = locate(found.clientX, found.clientY);
    if (!at) {
      return false;
    }
    var platformShape = pointing();
    var width = at.video.videoWidth || at.rect.width;
    var height = at.video.videoHeight || at.rect.height;
    var game = fit(
      { left: 0, top: 0, width: width, height: height },
      platformShape.native[0],
      platformShape.native[1],
    );
    var zone = platformShape.white_zone || WHOLE;
    var x = (at.at[0] * width - game.left) / game.width;
    var y = (at.at[1] * height - game.top) / game.height;
    return (
      x >= zone.left &&
      x <= 1 - zone.right &&
      y >= zone.top &&
      y <= 1 - zone.bottom
    );
  }

  // The bridge reads these as a mouse: position first, then the button.
  function mouse(kind, target, finger) {
    target.dispatchEvent(
      window.MouseEvent
        ? new window.MouseEvent(kind, {
            clientX: finger.clientX,
            clientY: finger.clientY,
            button: 0,
          })
        : {
            type: kind,
            bubbles: true,
            cancelable: true,
            clientX: finger.clientX,
            clientY: finger.clientY,
            button: 0,
          },
    );
  }

  function touches() {
    // The one finger that holds the button, and where its events go.
    var held = null;
    function own(event) {
      // The page's own controls and dialogs keep their touches.
      if (
        !pointing() ||
        event.target.closest(
          "button, input, select, a, [id^='astralemu-'], .modal-background",
        )
      ) {
        return false;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      return true;
    }
    function each(event, act) {
      if (own(event)) {
        Array.from(event.changedTouches).forEach(act);
      }
    }
    var handlers = {
      touchstart: function (finger, target) {
        if (held === null && touchable(finger)) {
          held = finger.identifier;
          mouse("mousemove", target, finger);
          mouse("mousedown", target, finger);
        }
      },
      touchmove: function (finger, target) {
        if (finger.identifier === held && touchable(finger)) {
          mouse("mousemove", target, finger);
        }
      },
      touchend: release,
      touchcancel: release,
    };
    function release(finger, target) {
      if (finger.identifier === held) {
        held = null;
        mouse("mouseup", target, finger);
      }
    }
    Object.keys(handlers).forEach(function (name) {
      window.addEventListener(
        name,
        function (event) {
          each(event, function (finger) {
            handlers[name](finger, event.target);
          });
        },
        { capture: true, passive: false },
      );
    });
  }

  function waitForPicture(left) {
    var video = document.querySelector("video");
    // The layout does not wait for a lit picture: a game that starts on a
    // black screen is turned all the same.
    if (video) {
      turn(video);
    }
    if (video && video.readyState >= 3 && video.currentTime > 0 && lit(video)) {
      window.setTimeout(coverOff, SETTLE);
    } else if (left > 0) {
      window.setTimeout(function () {
        waitForPicture(left - 1);
      }, POLL);
    } else {
      coverOff();
    }
  }

  // One value of the stream page's own address.
  function field(name) {
    var search = window.location.search || "";
    var found = new RegExp("[?&]" + name + "=([^&]*)").exec(search);
    return found ? found[1] : "";
  }

  // The size of a stream is fixed when it starts: a window that changed size
  // (moved to another screen, fullscreen) starts it again at the new size.
  function follow() {
    var pending = 0;
    window.addEventListener("resize", function () {
      pending += 1;
      var mine = pending;
      window.setTimeout(function () {
        var size = streamSize();
        var moved =
          Math.abs(size.width - Number(field("videoSizeCustom.width"))) >=
            STEP ||
          Math.abs(size.height - Number(field("videoSizeCustom.height"))) >=
            STEP;
        if (mine === pending && field("hostId") && moved) {
          tell("loading");
          open(field("hostId"), field("appId"), size.width, size.height);
        }
      }, DEBOUNCE);
    });
  }

  // The in-game menu's rotate button: flip the stored choice and start the
  // stream again at the shape it now asks for.
  function rotation() {
    window.addEventListener("astralemu-rotate", function () {
      try {
        window.localStorage.setItem(ROTATION, flipped() ? "0" : "1");
      } catch (error) {
        console.warn("astralemu: the rotation cannot be kept", error);
        return;
      }
      var size = streamSize();
      tell("loading");
      open(field("hostId"), field("appId"), size.width, size.height);
    });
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
    ["mousemove", "mousedown", "mouseup"].forEach(function (name) {
      window.addEventListener(name, pointer, true);
    });
    touches();
    follow();
    rotation();
    waitForPicture(POLLS);
  }

  // The stylesheet hides the page from the first paint; the class marks it.
  document.documentElement.classList.add("astralemu-pending");
  if (repairMouseMode()) {
    return;
  }
  coverOn();
  // A game opened from Play carries its platform: its shape comes first, so the
  // stream starts at the right size without a click. Anything else (plain
  // /steam, Steam Big Picture) starts at once at the window's size.
  if (!platform) {
    start();
  } else {
    fetch("/_astralemu/systems.json", { credentials: "same-origin" })
      .then(function (response) {
        return response.ok ? response.json() : {};
      })
      .catch(function () {
        return {};
      })
      .then(function (data) {
        shapes = data;
        start();
      });
  }
  function start() {
    if (shape() && shape().native) {
      document.documentElement.setAttribute("data-astralemu-rotatable", "1");
    }
    if (/\/stream\.html$/.test(window.location.pathname)) {
      bare();
    } else {
      home();
    }
  }
  window.addEventListener("load", decide);
})();
