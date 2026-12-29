// Offline test of the free Gemini path: first model over quota, second answers.
import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../api.mjs";

const env = { GEMINI_API_KEY: "g-fake", STRIPE_SECRET_KEY: "sk_test_fake", MAKER_CODE: "m1" };
const tried = [];
let body = null;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const ok = (d, status = 200) => new Response(JSON.stringify(d), { status });
  if (url.startsWith("https://generativelanguage.googleapis.com/")) {
    assert.equal(init.headers["x-goog-api-key"], "g-fake");
    const model = url.match(/models\/([^:]+):/)[1];
    tried.push(model);
    if (tried.length === 1) return ok({ error: { message: "quota exceeded" } }, 429);
    body = JSON.parse(init.body);
    const offers = [1, 2, 3].map((i) => ({ name: "O" + i, pitch: "p", price: 50 * i, billing: "one_time", why: "w" }));
    return ok({ candidates: [{ content: { parts: [{ text: JSON.stringify({ shop_name: "Kaapi Cart", tagline: "t", emoji: "☕", accent: "#5a3a1a", audience: "a", offers, launch_tip: "x" }) }] } }] });
  }
  if (url === "https://api.stripe.com/v1/account") return ok({ default_currency: "inr", country: "IN" });
  throw new Error("unexpected " + url);
};

test("free Gemini path with model fallback", async () => {
  const r = await handle(new Request("http://localhost:8787/api/generate", { method: "POST", headers: { "x-maker-code": "m1" }, body: JSON.stringify({ description: "Filter coffee cart in Whitefield" }) }), env);
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.equal(j.ai, "Gemini");
  assert.equal(j.shop.shop_name, "Kaapi Cart");
  assert.deepEqual(tried, ["gemini-3.1-flash-lite", "gemini-3-flash-preview"]);
  assert.equal(body.generationConfig.responseMimeType, "application/json");
  assert.ok(!JSON.stringify(body.generationConfig.responseJsonSchema).includes("additionalProperties"));
  const h = await (await handle(new Request("http://localhost:8787/api/health"), env)).json();
  assert.equal(h.ai, "Gemini");
});
