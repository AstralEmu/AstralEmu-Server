/* A way home from the streaming box's web UI, injected by the front door. */
(function () {
  "use strict";
  var ID = "astralemu-back";

  function build() {
    var link = document.createElement("a");
    link.id = ID;
    link.href = "/";
    link.textContent = "Retour \u00e0 RomM";
    link.style.cssText = [
      "position:fixed",
      "top:12px",
      "right:12px",
      "z-index:2147483000",
      "padding:8px 16px",
      "border-radius:999px",
      "font-weight:600",
      "font-size:14px",
      "text-decoration:none",
      "color:#07131f",
      "background:#f2d974",
      "box-shadow:0 2px 8px rgba(0,0,0,.35)",
    ].join(";");
    return link;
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
