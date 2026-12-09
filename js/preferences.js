window.scPref = {
  get(k) {
    const m = document.cookie.match(new RegExp("(?:^|; )sc_" + k + "=([^;]*)"));
    if (m) return decodeURIComponent(m[1]);
    try { return localStorage.getItem("sc_" + k); } catch (e) { return null; } // file:// pages may not keep cookies
  },
  set(k, v) {
    document.cookie = "sc_" + k + "=" + encodeURIComponent(v) + "; max-age=31536000; path=/; SameSite=Lax";
    try { localStorage.setItem("sc_" + k, v); } catch (e) {}
  },
};
if (window.scPref.get("theme") === "dark") document.documentElement.dataset.theme = "dark";
