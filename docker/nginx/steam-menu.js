// The in-game menu of the stream page: the RomM player's buttons
// (PlayerMenu.vue). Injected by the front door into the bridge's stream page.
(function () {
  "use strict";

  if (!/\/stream\.html$/.test(window.location.pathname)) {
    return;
  }
  var ITEMS = [
    ["pause", "Pause / resume"],
    ["restart", "Restart"],
    ["screenshot", "Screenshot"],
    ["fast_forward", "Fast forward"],
    ["quick_save", "Quick save (F2)"],
    ["quick_load", "Quick load (F4)"],
    ["load_state", "Save states"],
    ["rotate", "Rotate picture"],
    ["save_quit", "Save and quit"],
    ["exit", "Exit"],
  ];
  // Events the bridge forwards to the game: none may leave the menu.
  var EVENTS = [
    "click",
    "mousedown",
    "mouseup",
    "mousemove",
    "pointerdown",
    "pointerup",
    "pointermove",
    "touchstart",
    "touchmove",
    "touchend",
    "wheel",
    "keydown",
    "keyup",
  ];
  var VOLUME = "astralemu-volume";

  function make(tag, id, text) {
    var node = document.createElement(tag);
    if (id) {
      node.id = id;
    }
    if (tag === "button") {
      node.setAttribute("type", "button");
    }
    if (text) {
      node.textContent = text;
    }
    return node;
  }

  var toggle = make("button", "astralemu-menu-button", "\u2630");
  toggle.setAttribute("aria-label", "Menu");
  var panel = make("div", "astralemu-menu");
  panel.hidden = true;
  var grid = make("div", "astralemu-menu-actions");
  var states = make("ul", "astralemu-menu-states");
  states.hidden = true;
  var message = make("p", "astralemu-menu-message");
  message.setAttribute("role", "status");
  var buttons = {};
  var known = [];

  function say(text) {
    message.textContent = text;
  }

  function answer(response) {
    return response.json().then(function (body) {
      if (!response.ok) {
        throw new Error(body.error || "error " + response.status);
      }
      return body;
    });
  }

  function post(path, type, body) {
    return fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": type },
      body: body,
    }).then(answer);
  }

  function command(action, state) {
    return post(
      "/_astralemu/menu",
      "application/json",
      JSON.stringify({ action: action, state_id: state }),
    );
  }

  function failed(error) {
    say(error.message);
  }

  // Back to the game's RomM page, out of the frame that holds the stream.
  function leave(rom) {
    window.top.location.assign(rom ? "/rom/" + rom : "/");
  }

  function close() {
    panel.hidden = true;
    states.hidden = true;
    say("");
  }

  function open() {
    panel.hidden = false;
    grid.hidden = true;
    say("Loading");
    command("describe")
      .then(function (body) {
        known = body.states;
        ITEMS.forEach(function (item) {
          buttons[item[0]].hidden = body.actions.indexOf(item[0]) < 0;
        });
        buttons.exit.setAttribute("data-rom", body.rom_id || "");
        // Turning is the page's own business (steam-screen.js), offered as in
        // the RomM player: on a portrait window, for a game of known shape.
        buttons.rotate.hidden = !(
          document.documentElement.getAttribute("data-astralemu-rotatable") &&
          window.innerHeight > window.innerWidth
        );
        grid.hidden = false;
        say("");
      })
      .catch(failed);
  }

  function listStates() {
    states.textContent = "";
    states.hidden = !states.hidden;
    if (!known.length) {
      say("RomM keeps no state for this game");
    }
    known.forEach(function (state) {
      var row = make("li");
      var load = make("button", "", state.file_name);
      load.addEventListener("click", function () {
        command("load_state", state.id).then(close).catch(failed);
      });
      row.appendChild(load);
      states.appendChild(row);
    });
  }

  function screenshot() {
    var video = document.querySelector("video");
    if (!video || !video.videoWidth) {
      say("No picture to capture");
      return;
    }
    var canvas = make("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0);
    canvas.toBlob(function (blob) {
      post("/_astralemu/screenshot", "image/png", blob)
        .then(function () {
          say("Screenshot saved to RomM");
        })
        .catch(failed);
    }, "image/png");
  }

  function press(action) {
    if (action === "screenshot") {
      screenshot();
    } else if (action === "rotate") {
      close();
      window.dispatchEvent(new window.CustomEvent("astralemu-rotate"));
    } else if (action === "load_state") {
      listStates();
    } else {
      var rom = buttons.exit.getAttribute("data-rom");
      command(action)
        .then(function () {
          if (action === "exit" || action === "save_quit") {
            leave(rom);
          } else {
            close();
          }
        })
        .catch(failed);
    }
  }

  // The stream's own sound, on this device only.
  function volume() {
    var slider = make("input", "astralemu-menu-volume");
    slider.setAttribute("type", "range");
    slider.setAttribute("min", "0");
    slider.setAttribute("max", "100");
    slider.setAttribute("aria-label", "Volume");
    slider.value = window.localStorage.getItem(VOLUME) || "100";
    function apply() {
      document.querySelectorAll("video, audio").forEach(function (media) {
        media.volume = Number(slider.value) / 100;
      });
    }
    slider.addEventListener("input", function () {
      window.localStorage.setItem(VOLUME, slider.value);
      apply();
    });
    // The bridge creates its media elements after this script runs.
    document.addEventListener("playing", apply, true);
    return slider;
  }

  function build() {
    ITEMS.forEach(function (item) {
      var button = make("button", "", item[1]);
      button.addEventListener("click", function () {
        press(item[0]);
      });
      buttons[item[0]] = button;
      grid.appendChild(button);
    });
    var shut = make("button", "astralemu-menu-close", "Close");
    shut.addEventListener("click", close);
    [grid, volume(), states, message, shut].forEach(function (node) {
      panel.appendChild(node);
    });
    toggle.addEventListener("click", function () {
      if (panel.hidden) {
        open();
      } else {
        close();
      }
    });
    [toggle, panel].forEach(function (root) {
      EVENTS.forEach(function (name) {
        root.addEventListener(name, function (event) {
          event.stopPropagation();
        });
      });
      document.body.appendChild(root);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", build);
  } else {
    build();
  }
})();
