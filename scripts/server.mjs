// Local server: serves docs/ and the same API as the Worker, reading keys from .env.
// Run: node scripts/server.mjs   then open http://localhost:8787
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { handle } from "../worker/api.mjs";

const root = new URL("..", import.meta.url).pathname;
// Re-read .env and .maker-code on every API call, so keys added later work without a restart.
function loadEnv() {
  const env = { ALLOWED_ORIGINS: "http://localhost:8787,https://tushararorata.github.io" };
  if (existsSync(join(root, ".env"))) {
    for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m && m[2]) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  if (existsSync(join(root, "gcp-key.json"))) env.GCP_SA_JSON = readFileSync(join(root, "gcp-key.json"), "utf8");
  if (existsSync(join(root, ".maker-code"))) env.MAKER_CODE = readFileSync(join(root, ".maker-code"), "utf8").trim();
  return env;
}
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost:8787");
  if (url.pathname.startsWith("/api/")) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const r = await handle(new Request(url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body }), loadEnv());
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
    return;
  }
  let p = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  if (p.endsWith("/")) p += "index.html";
  const file = join(root, "docs", p);
  if (!file.startsWith(join(root, "docs")) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404); res.end("Not found"); return;
  }
  res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
  res.end(readFileSync(file));
}).listen(8787, () => console.log("Sixty running on http://localhost:8787"));
