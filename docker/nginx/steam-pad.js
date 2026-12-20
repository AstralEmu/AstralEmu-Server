// One standard gamepad for the streamed box, plugged in as soon as the stream
// page runs, so Steam has a controller with or without a game. The bridge reads
// pads through navigator.getGamepads (also available over plain http), so the
// pad is one more entry of that list. Only the drawn touch buttons change with
// the console: the layouts are the RomM player's own (pads.json).
(function () {
  "use strict";

  if (!/\/stream\.html$/.test(window.location.pathname)) {
    return;
  }

  // Far above the browser's own slots, so a real pad never takes it.
  var SLOT = 16;
  var POLL = 250;
  // Share of the radius that gives a full deflection, and that presses a
  // direction of the cross (both the RomM player's).
  var REACH = 0.8;
  var THRESHOLD = 0.3;

  // RetroPad names to the standard gamepad's positions.
  var BUTTONS = {
    B: 0,
    A: 1,
    Y: 2,
    X: 3,
    L: 4,
    R: 5,
    L2: 6,
    R2: 7,
    SELECT: 8,
    START: 9,
    L3: 10,
    R3: 11,
    UP: 12,
    DOWN: 13,
    LEFT: 14,
    RIGHT: 15,
    GUIDE: 16,
  };
  // Buttons of a console that are a stick direction on the standard pad.
  var AXES = {
    R_X_MINUS: [2, -1],
    R_X_PLUS: [2, 1],
    R_Y_MINUS: [3, -1],
    R_Y_PLUS: [3, 1],
  };
  var STICKS = { L_X: 0, R_X: 2 };
  var CROSS = ["UP", "DOWN", "LEFT", "RIGHT"];

  var pad = {
    id: "AstralEmu virtual pad (STANDARD GAMEPAD)",
    index: SLOT,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, function () {
      return { pressed: false, touched: false, value: 0 };
    }),
  };

  var read = window.navigator.getGamepads;
  Object.defineProperty(window.navigator, "getGamepads", {
    configurable: true,
    value: function () {
      var list = read ? Array.from(read.call(window.navigator)) : [];
      list[SLOT] = pad;
      return list;
    },
  });

  function set(name, down) {
    pad.timestamp += 1;
    if (name in AXES) {
      pad.axes[AXES[name][0]] = down ? AXES[name][1] : 0;
      return;
    }
    var button = pad.buttons[BUTTONS[name]];
    button.pressed = down;
    button.touched = down;
    button.value = down ? 1 : 0;
  }

  // The bridge listens for this once its page is built, which the video
  // element shows.
  function plug() {
    if (!document.querySelector("video")) {
      window.setTimeout(plug, POLL);
      return;
    }
    var event = new window.Event("gamepadconnected");
    Object.defineProperty(event, "gamepad", { value: pad });
    window.dispatchEvent(event);
  }

  // The picture's placement, set by the screen script: a turned picture turns
  // the pad with it, as the RomM player does.
  function turned() {
    return (
      document.documentElement.getAttribute("data-astralemu-turned") === "1"
    );
  }

  // Where the pad is drawn: the whole window; the turned window; or, under an
  // upright picture in a tall window, its bottom 16:10 (the RomM player's).
  function area(root) {
    var width = window.innerWidth;
    var height = window.innerHeight;
    var style = root.style;
    if (turned()) {
      style.left = "50%";
      style.top = "50%";
      style.right = "auto";
      style.bottom = "auto";
      style.width = height + "px";
      style.height = width + "px";
      style.transform = "translate(-50%, -50%) rotate(90deg)";
      return { width: height, height: width, offset: 0, scale: 1 };
    }
    style.left = "";
    style.top = "";
    style.right = "";
    style.bottom = "";
    style.width = "";
    style.height = "";
    style.transform = "";
    if (height <= width) {
      return { width: width, height: height, offset: 0, scale: 1 };
    }
    var low = (width * 10) / 16;
    return { width: width, height: low, offset: height - low, scale: 1.6 };
  }

  // Position and size inside a box, from the edge the control is gripped by.
  function place(node, spec, width, height, box) {
    var x = (spec.margin_x / 100) * box.width;
    var y = (spec.margin_y / 100) * box.height;
    var left = {
      left: x,
      center: (box.width - width) / 2 + x,
      right: box.width - width - x,
    }[spec.grip_x];
    var top = {
      top: y,
      center: (box.height - height) / 2 + y,
      bottom: box.height - height - y,
    }[spec.grip_y];
    node.style.left = left + "px";
    node.style.top = (box.offset || 0) + top + "px";
    node.style.width = width + "px";
    node.style.height = height + "px";
  }

  function add(parent, className, label) {
    var node = document.createElement("div");
    node.className = className;
    node.textContent = label || "";
    parent.appendChild(node);
    return node;
  }

  // A control follows the finger that took it, even outside its own shape.
  function hold(node, move, release) {
    var finger = null;
    node.addEventListener("pointerdown", function (event) {
      event.preventDefault();
      finger = event.pointerId;
      node.setPointerCapture(finger);
      node.classList.add("pressed");
      move(event);
    });
    node.addEventListener("pointermove", function (event) {
      if (event.pointerId === finger) {
        move(event);
      }
    });
    ["pointerup", "pointercancel"].forEach(function (name) {
      node.addEventListener(name, function (event) {
        if (event.pointerId === finger) {
          finger = null;
          node.classList.remove("pressed");
          release();
        }
      });
    });
  }

  // Where the finger is from the control's middle, at most 1 away.
  function vector(event, node) {
    var box = node.getBoundingClientRect();
    var reach = (box.width / 2) * REACH;
    var x = (event.clientX - box.left - box.width / 2) / reach;
    var y = (event.clientY - box.top - box.height / 2) / reach;
    var length = Math.max(1, Math.hypot(x, y));
    // The finger's direction in the pad's own frame.
    return turned() ? [y / length, -x / length] : [x / length, y / length];
  }

  function cross(node) {
    function press(x, y) {
      [y < -THRESHOLD, y > THRESHOLD, x < -THRESHOLD, x > THRESHOLD].forEach(
        function (down, at) {
          set(CROSS[at], down);
        },
      );
    }
    hold(
      node,
      function (event) {
        var to = vector(event, node);
        press(to[0], to[1]);
      },
      function () {
        press(0, 0);
      },
    );
  }

  function stick(node, axis) {
    function push(x, y) {
      pad.timestamp += 1;
      pad.axes[axis] = x;
      pad.axes[axis + 1] = y;
    }
    hold(
      node,
      function (event) {
        var to = vector(event, node);
        push(to[0], to[1]);
      },
      function () {
        push(0, 0);
      },
    );
  }

  function wire(node, name) {
    hold(
      node,
      function () {
        set(name, true);
      },
      function () {
        set(name, false);
      },
    );
  }

  function draw(root, layout) {
    var screen = area(root);
    var base = Math.min(screen.width, screen.height) * screen.scale;
    root.textContent = "";
    Object.keys(layout.groups).forEach(function (key) {
      var group = layout.groups[key];
      var names = Object.keys(group.elements);
      var width = (group.width / 100) * base;
      var height = (group.height / 100) * base;
      if (
        CROSS.every(function (name) {
          return names.indexOf(name) >= 0;
        })
      ) {
        var side = Math.max(width, height);
        var press = add(root, "astralemu-control astralemu-cross", "\u271b");
        place(press, group, side, side, screen);
        cross(press);
        return;
      }
      var frame = add(root, "astralemu-group");
      place(frame, group, width, height, screen);
      names.forEach(function (name) {
        var element = group.elements[name];
        var node = add(
          frame,
          "astralemu-control astralemu-" + (element.shape || "round"),
          element.label,
        );
        node.style.backgroundColor = element.color || "";
        place(
          node,
          element,
          (element.width / 100) * width,
          (element.height / 100) * height,
          { width: width, height: height },
        );
        wire(node, element.retroarch);
      });
    });
    Object.keys(layout.sticks).forEach(function (key) {
      var spec = layout.sticks[key];
      var size = (spec.size / 100) * base;
      var node = add(root, "astralemu-control astralemu-stick");
      place(node, spec, size, size, screen);
      stick(node, STICKS[spec.retroarch_x]);
    });
  }

  // The bridge also reads mouse and touch on the whole document: what lands on
  // the drawn pad stops there.
  function shield(root) {
    [
      "mousedown",
      "mousemove",
      "mouseup",
      "click",
      "wheel",
      "contextmenu",
      "touchstart",
      "touchmove",
      "touchend",
      "touchcancel",
    ].forEach(function (name) {
      root.addEventListener(name, function (event) {
        event.stopPropagation();
        if (name === "contextmenu" || name === "touchstart") {
          event.preventDefault();
        }
      });
    });
  }

  function overlay(layouts) {
    var found = /[?&]platform=([^&]*)/.exec(window.location.search);
    var platform = found ? decodeURIComponent(found[1]) : "";
    var layout = Object.prototype.hasOwnProperty.call(layouts, platform)
      ? layouts[platform]
      : layouts.standard;
    var root = add(document.body, "");
    root.id = "astralemu-pad";
    shield(root);
    var toggle = document.createElement("button");
    toggle.id = "astralemu-pad-toggle";
    toggle.setAttribute("type", "button");
    toggle.setAttribute("aria-label", "Touch gamepad");
    toggle.setAttribute("title", "Touch gamepad");
    toggle.textContent = "\ud83c\udfae";
    document.body.appendChild(toggle);
    // Shown from the start where it is the only way to play.
    root.hidden = !(
      window.navigator.maxTouchPoints > 0 ||
      window.innerHeight > window.innerWidth
    );
    toggle.addEventListener("click", function () {
      root.hidden = !root.hidden;
    });
    ["resize", "astralemu-layout"].forEach(function (name) {
      window.addEventListener(name, function () {
        draw(root, layout);
      });
    });
    draw(root, layout);
  }

  plug();
  fetch("/_astralemu/pads.json", { credentials: "same-origin" })
    .then(function (response) {
      if (!response.ok) {
        throw new Error("error " + response.status);
      }
      return response.json();
    })
    .then(overlay)
    .catch(function (error) {
      console.error("astralemu: no touch layout", error);
    });
})();
