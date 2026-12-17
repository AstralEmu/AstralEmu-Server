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
        return open(
          ids[0],
          found.app_id,
          even(window.innerWidth),
          even(window.innerHeight),
        );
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
  function follow() {
    var search = window.location.search || "";
    function field(name) {
      var found = new RegExp("[?&]" + name + "=([^&]*)").exec(search);
      return found ? found[1] : "";
    }
    var pending = 0;
    window.addEventListener("resize", function () {
      pending += 1;
      var mine = pending;
      window.setTimeout(function () {
        var width = even(window.innerWidth);
        var height = even(window.innerHeight);
        var moved =
          Math.abs(width - Number(field("videoSizeCustom.width"))) >= STEP ||
          Math.abs(height - Number(field("videoSizeCustom.height"))) >= STEP;
        if (mine === pending && field("hostId") && moved) {
          tell("loading");
          open(field("hostId"), field("appId"), width, height);
        }
      }, DEBOUNCE);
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
    follow();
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
