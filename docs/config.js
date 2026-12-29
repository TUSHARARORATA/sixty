// Where the API lives: the Cloudflare Worker when served from GitHub Pages, same origin when run locally.
window.SIXTY_API = location.hostname.endsWith("github.io") ? "https://sixty-api.tushararorata.workers.dev" : "";
window.sixty = {
  async call(path, body) {
    const headers = { "content-type": "application/json" };
    const code = localStorage.getItem("sixty_maker_code");
    if (code) headers["x-maker-code"] = code;
    const res = await fetch(window.SIXTY_API + path, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({ error: "The server sent an unreadable answer." }));
    if (!res.ok) { const e = new Error(data.error || "Request failed"); e.status = res.status; throw e; }
    return data;
  },
  money(amount, currency) {
    try { return new Intl.NumberFormat(currency === "inr" ? "en-IN" : undefined, { style: "currency", currency: currency.toUpperCase(), maximumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount); }
    catch { return `${currency.toUpperCase()} ${amount}`; }
  },
  esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); },
};
