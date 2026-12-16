/* Two doors on RomM's own pages, added by the front door: the streaming box's
 * web UI (/access/) and the Moonlight session (/steam/). No fork, no RomM
 * change: nginx injects this file into every page. */
(function () {
  "use strict";
  var MARK = "data-astralemu-nav";
  var ENTRIES = [
    ["Steam", "/steam/", "mdi-gamepad-variant-outline"],
    ["Access", "/access/", "mdi-monitor"],
  ];

  // The entries join RomM's own menu as copies of one of its links, so they
  // carry its style in every theme. A copy has no router listener: it loads the
  // page, which is what a destination outside RomM needs.
  function entry(model, label, href, icon) {
    var link = model.cloneNode(true);
    link.classList.remove(
      "router-link-active",
      "router-link-exact-active",
      "r-segmented-control__btn--active",
    );
    link.removeAttribute("aria-current");
    link.setAttribute("href", href);
    link.setAttribute("aria-label", label);
    link.setAttribute(MARK, "");
    link.querySelector(".r-segmented-control__label").textContent = label;
    var glyph = link.querySelector(".mdi");
    glyph.className = glyph.className.replace(/mdi-[\w-]+/, icon);
    return link;
  }

  function apply() {
    var model = document.querySelector('.r-nav__center a[href="/search"]');
    if (!model || model.parentNode.querySelector("[" + MARK + "]")) {
      return;
    }
    ENTRIES.forEach(function (item) {
      model.parentNode.appendChild(entry(model, item[0], item[1], item[2]));
    });
  }

  apply();
  new MutationObserver(apply).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
})();
