// The Moonlight bridge as a bare screen: straight into the gaming app at the
// size of this window, nothing around the picture but a fullscreen button in
// its corner. Injected by the front door into the bridge's two pages.
(function () {
  "use strict";

  var app = document.currentScript.getAttribute("data-app");

  // The page stays hidden until this script has decided what to show.
  function reveal() {
    document.documentElement.classList.remove("astralemu-pending");
    document.documentElement.classList.add("astralemu-decided");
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

  function streamUrl(hostId, appId) {
    return (
      "stream.html?hostId=" +
      hostId +
      "&appId=" +
      appId +
      "&videoSize=custom&videoSizeCustom.width=" +
      even(window.innerWidth) +
      "&videoSizeCustom.height=" +
      even(window.innerHeight)
    );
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
      return undefined;
    }
    return lines("api/apps?host_id=" + ids[0]).then(function (messages) {
      var found = messages[0].apps.find(function (item) {
        return item.title === app;
      });
      if (found) {
        window.location.replace(streamUrl(ids[0], found.app_id));
        return undefined;
      }
      return enter(ids.slice(1));
    });
  }

  // With nothing to stream (not paired yet, host off) the bridge's own page
  // stays: that is where it gets fixed. Until that is decided the page is
  // hidden (see the stylesheet), so the bridge's own host list never flashes
  // before the picture.
  function home() {
    window.setTimeout(reveal, 1200);
    lines("api/hosts")
      .then(function (messages) {
        return enter(paired(messages));
      })
      .catch(function (error) {
        console.error("astralemu: no stream to open", error);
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
    reveal();
    var button = document.createElement("button");
    button.id = "astralemu-fullscreen";
    button.setAttribute("type", "button");
    button.setAttribute("aria-label", "Fullscreen");
    button.setAttribute("title", "Fullscreen");
    button.textContent = "\u26f6";
    button.addEventListener("click", fullscreen);
    document.body.appendChild(button);
  }

  // The stylesheet hides the page from the first paint; the class marks it.
  document.documentElement.classList.add("astralemu-pending");
  if (/\/stream\.html$/.test(window.location.pathname)) {
    bare();
  } else {
    home();
  }
  window.addEventListener("load", reveal);
})();
