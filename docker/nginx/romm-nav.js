/* Two doors on RomM's own pages, added by the front door: the streaming box's
 * web UI (/access/) and the Moonlight session (/steam/). No fork, no RomM
 * change: nginx injects this file into every page. */
(function () {
  "use strict";
  var ID = "astralemu-nav";

  function build() {
    var box = document.createElement("div");
    box.id = ID;
    box.style.cssText = [
      "position:fixed",
      "top:12px",
      "right:12px",
      "z-index:2147483000",
      "display:flex",
      "gap:8px",
    ].join(";");
    [
      ["Acc\u00e8s", "/access/"],
      ["Steam", "/steam/"],
    ].forEach(function (entry) {
      var link = document.createElement("a");
      link.href = entry[1];
      link.textContent = entry[0];
      link.style.cssText = [
        "padding:8px 16px",
        "border-radius:999px",
        "font-weight:600",
        "font-size:14px",
        "text-decoration:none",
        "color:#07131f",
        "background:#f2d974",
        "box-shadow:0 2px 8px rgba(0,0,0,.35)",
      ].join(";");
      box.appendChild(link);
    });
    return box;
  }

  function apply() {
    if (document.getElementById(ID) || !document.body) {
      return;
    }
    document.body.appendChild(build());
  }

  apply();
  new MutationObserver(apply).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
})();
