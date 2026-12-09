(() => {
  const $ = (id) => document.getElementById(id);
  const w = $("workArea"), status = $("status");
  const ranges = [...document.querySelectorAll("input[type=range]")];
  window.__syncRanges = () => ranges.forEach((r) => r.style.setProperty("--p", ((r.value - r.min) / (r.max - r.min)) * 100 + "%"));
  ranges.forEach((r) => r.addEventListener("input", window.__syncRanges));
  window.__syncRanges();
  const sheet = (s) => { w.dataset.sheet = s; $("openSettingsBtn").classList.toggle("sheet-open", s === "settings"); };
  $("openSettingsBtn").onclick = () => sheet(w.dataset.sheet === "settings" ? "" : "settings");
  $("topExportBtn").onclick = () => { sheet("export"); $("secExport").scrollIntoView({ block: "nearest", behavior: "smooth" }); };
  $("scrim").onclick = () => sheet("");
  document.querySelectorAll(".sec-close").forEach((b) => (b.onclick = () => sheet("")));
  $("selectToolBtn").onclick = () => document.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyV", key: "v", bubbles: true }));
  // on phones the status line is a toast that fades after a few seconds
  let toastTimer;
  new MutationObserver(() => {
    status.setAttribute("data-show", "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => status.removeAttribute("data-show"), 9000);
  }).observe(status, { childList: true, characterData: true, subtree: true });
  $("resetBtn").addEventListener("click", () => sheet(""));
})();
