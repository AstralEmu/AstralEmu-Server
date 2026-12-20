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
    ["controls", "Controls"],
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
  var settings = null;
  var REMAP = "astralemu-menu-remap";
  // The browser's standard gamepad buttons, in the order the Gamepad API
  // numbers them.
  var PAD = [
    "B",
    "A",
    "Y",
    "X",
    "L",
    "R",
    "L2",
    "R2",
    "SELECT",
    "START",
    "L3",
    "R3",
    "UP",
    "DOWN",
    "LEFT",
    "RIGHT",
  ];
  var mapping = null;
  var profile = null;
  var remap = null;
  var save = null;
  var reset = null;
  var waiting = null;
  var frames = 0;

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
    remap.hidden = true;
    save.hidden = true;
    reset.hidden = true;
    stopWaiting();
    say("");
  }

  function get(url) {
    return fetch(url, { credentials: "same-origin" }).then(answer);
  }

  function nameOf(input) {
    if (input === null) {
      return "";
    }
    var parts = String(input).split(":");
    if (parts[0] === "kb") {
      return "Key " + parts[1];
    }
    // A bare number is the fork's legacy shape: a gamepad button index.
    var index = parts[0] === "gp" ? Number(parts[1]) : Number(input);
    return "Pad " + (PAD[index] || (parts.length > 1 ? parts[1] : input));
  }

  function stopWaiting() {
    if (!waiting) {
      return;
    }
    document.removeEventListener("keydown", captureKey, true);
    window.removeEventListener("gamepadconnected", update);
    window.removeEventListener("gamepaddisconnected", update);
    window.cancelAnimationFrame(frames);
    waiting = null;
    frames = 0;
  }

  function pads() {
    return (window.navigator.getGamepads() || []).filter(function (pad) {
      return pad && pad.connected;
    });
  }

  function update() {}

  function capturePad() {
    if (!waiting) {
      return;
    }
    var pressed = pads().some(function (pad) {
      return pad.buttons.some(function (one, index) {
        if (one.pressed) {
          assign("gp:" + index);
          return true;
        }
        return false;
      });
    });
    if (pressed) {
      return;
    }
    frames = window.requestAnimationFrame(capturePad);
  }

  function captureKey(event) {
    if (event.key === "Escape") {
      stopWaiting();
      say("");
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (["Shift", "Control", "Alt", "Meta"].indexOf(event.key) >= 0) {
      return;
    }
    assign("kb:" + event.code);
  }

  function assign(input) {
    for (var used in mapping.buttons) {
      if (used === input || mapping.buttons[used] === waiting) {
        delete mapping.buttons[used];
      }
    }
    mapping.buttons[input] = waiting;
    stopWaiting();
    drawRemap();
  }

  function waitFor(consoleButton) {
    stopWaiting();
    waiting = consoleButton;
    say("Press a button or key for " + consoleButton);
    document.addEventListener("keydown", captureKey, true);
    window.addEventListener("gamepadconnected", update);
    window.addEventListener("gamepaddisconnected", update);
    frames = window.requestAnimationFrame(capturePad);
  }

  function clearButton(consoleButton) {
    stopWaiting();
    for (var input in mapping.buttons) {
      if (mapping.buttons[input] === consoleButton) {
        delete mapping.buttons[input];
      }
    }
    drawRemap();
  }

  function drawRemap() {
    var list = document.getElementById(REMAP);
    list.textContent = "";
    var groups = profile.groups;
    for (var group in groups) {
      var names = groups[group].elements;
      for (var name in names) {
        var row = make("div", "", "");
        row.className = "astralemu-remap-row";
        var chip = make("span", "", "");
        chip.className = "astralemu-remap-chip";
        chip.textContent = names[name].label;
        var title = make("span", "", "");
        title.textContent = name;
        var value = make("span", "", "");
        value.className = "astralemu-remap-value";
        value.textContent = nameOf(current(name));
        var map = make("button", "", "Map");
        map.addEventListener("click", waitFor.bind(null, name));
        var clear = make("button", "", "Clear");
        clear.disabled = !current(name);
        clear.addEventListener("click", clearButton.bind(null, name));
        [chip, title, value, map, clear].forEach(function (node) {
          row.appendChild(node);
        });
        list.appendChild(row);
      }
    }
    say("");
  }

  function current(consoleButton) {
    for (var input in mapping.buttons) {
      if (mapping.buttons[input] === consoleButton) {
        return input;
      }
    }
    return null;
  }

  function saveControls() {
    stopWaiting();
    put(SETTINGS(settings.core), mapping).then(function () {
      close();
      say("Saved; the box applies it at the next start of the game");
    }, failed);
  }

  function resetControls() {
    stopWaiting();
    mapping = {
      buttons: copy(profile.default_mapping.buttons),
      axes: copy(profile.default_mapping.axes),
    };
    drawRemap();
  }

  function copy(table) {
    var out = {};
    for (var key in table) {
      out[key] = table[key];
    }
    return out;
  }

  function put(url, body) {
    return fetch(url, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(answer);
  }

  function openControls() {
    panel.hidden = false;
    grid.hidden = true;
    stopWaiting();
    say("Loading");
    get("/_astralemu/retroarch/controllers/" + settings.platform)
      .then(function (found) {
        profile = found;
        return get(SETTINGS(settings.core));
      })
      .then(function (found) {
        mapping = found || {
          buttons: copy(profile.default_mapping.buttons),
          axes: copy(profile.default_mapping.axes),
        };
        remap.hidden = false;
        save.hidden = false;
        reset.hidden = false;
        drawRemap();
      })
      .catch(failed);
  }

  function SETTINGS(core) {
    return "/_astralemu/retroarch/settings/" + core + "/button-mapping";
  }

  function open() {
    remap.hidden = true;
    save.hidden = true;
    reset.hidden = true;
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
        // Only a RetroArch game has a console-button profile to remap (the
        // fork offered the dialog in its player for the same cores).
        settings = body.controls;
        buttons.controls.hidden = !settings;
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
    if (action === "controls") {
      openControls();
    } else if (action === "screenshot") {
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
    remap = make("div", REMAP, "");
    remap.hidden = true;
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
    save = make("button", "astralemu-menu-save", "Save");
    save.hidden = true;
    save.addEventListener("click", saveControls);
    reset = make("button", "astralemu-menu-reset", "Reset to defaults");
    reset.hidden = true;
    reset.addEventListener("click", resetControls);
    [grid, volume(), states, remap, save, reset, message, shut].forEach(
      function (node) {
        panel.appendChild(node);
      },
    );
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
