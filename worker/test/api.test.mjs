// Offline test: fakes Claude and Stripe HTTP replies and runs the whole flow
// (design -> launch -> shop -> checkout -> board -> coach -> add offer). Run: node --test worker/test/
import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../api.mjs";

const env = { ANTHROPIC_API_KEY: "test-claude", STRIPE_SECRET_KEY: "sk_test_fake", MAKER_CODE: "m1", ALLOWED_ORIGINS: "http://localhost:8787" };
const offers = [
  { name: "Taster box", pitch: "Four eggless cupcakes", price: 349, billing: "one_time", why: "Low-risk first buy" },
  { name: "Custom cake (1 kg)", pitch: "Your design, delivered", price: 1299, billing: "one_time", why: "Core offer" },
  { name: "Cake club", pitch: "One cake every month", price: 999, billing: "monthly", why: "Repeat buyers" },
];
const products = new Map(), prices = new Map(), sessions = [];
let n = 0, lastClaudeBody = null;

function parseForm(body) {
  const o = {};
  for (const [k, v] of new URLSearchParams(body)) o[k] = v;
  return o;
}
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const ok = (d) => new Response(JSON.stringify(d), { status: 200, headers: { "content-type": "application/json" } });
  if (url.startsWith("https://api.anthropic.com")) {
    lastClaudeBody = JSON.parse(init.body);
    assert.equal(init.headers["anthropic-version"], "2026-10-21");
    const isCoach = lastClaudeBody.system.includes("growth coach");
    const out = isCoach
      ? { read: "2 orders, all Taster box.", moves: ["a", "b", "c", "d"], new_offer: { name: "Taster + cake bundle", pitch: "Best of both", price: 1499, billing: "one_time", why: "Taster sells" } }
      : { shop_name: "Eggless Joy", tagline: "Cakes", emoji: "🎂", accent: "#7a2d4f", audience: "Families", offers, launch_tip: "Post in society WhatsApp groups" };
    return ok({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(out) }] });
  }
  assert.ok(url.startsWith("https://api.stripe.com/v1"), url);
  assert.equal(init.headers.authorization, "Bearer sk_test_fake");
  const path = url.slice("https://api.stripe.com/v1".length);
  const f = init.body ? parseForm(init.body) : {};
  if (path === "/account") return ok({ default_currency: "inr", country: "IN" });
  if (path === "/products" && init.method === "POST") {
    const id = `prod_${++n}`, md = {};
    for (const [k, v] of Object.entries(f)) if (k.startsWith("metadata[")) md[k.slice(9, -1)] = v;
    const p = { id, name: f.name, description: f.description, metadata: md };
    products.set(id, p); return ok(p);
  }
  if (path.startsWith("/products/prod_") && init.method === "POST") {
    const p = products.get(path.slice(10));
    for (const [k, v] of Object.entries(f)) if (k.startsWith("metadata[")) p.metadata[k.slice(9, -1)] = v;
    return ok(p);
  }
  if (path === "/prices" && init.method === "POST") {
    const id = `price_${++n}`;
    const p = { id, active: true, product: f.product, currency: f.currency, unit_amount: Number(f.unit_amount), lookup_key: f.lookup_key,
      recurring: f["recurring[interval]"] ? { interval: f["recurring[interval]"] } : null, metadata: { why: f["metadata[why]"] } };
    prices.set(f.lookup_key, p); return ok(p);
  }
  if (path.startsWith("/prices?")) {
    const q = new URLSearchParams(path.slice(8));
    const data = q.getAll("lookup_keys[]").filter((k) => prices.has(k)).map((k) => ({ ...prices.get(k), product: products.get(prices.get(k).product) }));
    return ok({ data });
  }
  if (path === "/checkout/sessions" && init.method === "POST") {
    assert.equal(f["billing_address_collection"], "required");
    const s = { id: `cs_${++n}`, url: "https://checkout.stripe.com/c/pay/x", mode: f.mode, metadata: { sixty_shop: f["metadata[sixty_shop]"], sixty_index: f["metadata[sixty_index]"], sixty_offer: f["metadata[sixty_offer]"] }, price: f["line_items[0][price]"], success_url: f.success_url };
    sessions.push(s); return ok(s);
  }
  if (path.startsWith("/checkout/sessions?")) {
    // pretend every created session was paid
    const data = sessions.map((s, i) => ({ ...s, created: 1767000000 + i, amount_total: [...prices.values()].find((p) => p.id === s.price).unit_amount, currency: "inr", customer_details: { address: { city: "Bengaluru" } } }));
    return ok({ data: data.reverse(), has_more: false });
  }
  throw new Error("unexpected " + path);
};

const req = (path, body, code = "m1") => new Request("http://localhost:8787" + path, body === undefined
  ? { headers: { origin: "http://localhost:8787" } }
  : { method: "POST", headers: { "content-type": "application/json", "x-maker-code": code, origin: "http://localhost:8787" }, body: JSON.stringify(body) });

test("full flow", async () => {
  let r = await handle(req("/api/generate", { description: "Home bakery in Indiranagar" }, "wrong"), env);
  assert.equal(r.status, 401);

  r = await handle(req("/api/generate", { description: "Home bakery in Indiranagar selling eggless cakes" }), env);
  assert.equal(r.status, 200);
  const { shop, currency } = await r.json();
  assert.equal(currency, "inr");
  assert.equal(shop.offers.length, 3);
  assert.equal(lastClaudeBody.model, "claude-opus-5-6");
  assert.equal(lastClaudeBody.output_config.format.type, "json_schema");

  r = await handle(req("/api/launch", { shop }), env);
  const { id } = await r.json();
  assert.match(id, /^[a-z0-9]{6}$/);
  assert.equal(prices.get(`sixty_${id}_0`).unit_amount, 34900); // rupees -> paise
  assert.deepEqual(prices.get(`sixty_${id}_2`).recurring, { interval: "month" });

  r = await handle(req(`/api/shop/${id}`), env);
  const pub = (await r.json()).shop;
  assert.equal(pub.name, "Eggless Joy");
  assert.equal(pub.offers[0].price, 349);
  assert.equal(pub.offers[0].why, undefined, "owner notes must not be public");
  assert.equal(r.headers.get("access-control-allow-origin"), "http://localhost:8787");

  r = await handle(req("/api/checkout", { id, index: 0, return_base: "https://evil.example/x" }), env);
  assert.equal(r.status, 200);
  assert.ok(sessions[0].success_url.startsWith("http://localhost:8787/"), "no open redirect");
  assert.equal(sessions[0].mode, "payment");
  await handle(req("/api/checkout", { id, index: 2, return_base: "http://localhost:8787/shop.html?s=" + id }), env);
  assert.equal(sessions[1].mode, "subscription");
  assert.equal(sessions[1].success_url, `http://localhost:8787/shop.html?s=${id}&paid=1`);

  r = await handle(req(`/api/board/${id}`), env);
  const b = await r.json();
  assert.equal(b.count, 2);
  assert.equal(b.revenue, 349 + 999);
  assert.equal(b.mrr, 999);

  r = await handle(req("/api/coach", { id }), env);
  const { advice } = await r.json();
  assert.equal(advice.moves.length, 3);
  assert.ok(lastClaudeBody.messages[0].content.includes('"total_orders":2'), "coach sees real numbers");

  r = await handle(req("/api/offer", { id, offer: advice.new_offer }), env);
  assert.equal((await r.json()).index, 3);
  r = await handle(req(`/api/shop/${id}`), env);
  const after = (await r.json()).shop;
  assert.equal(after.offers.length, 4);
  assert.equal(after.offers[3].ai_added, true);
});

test("refuses live Stripe keys", async () => {
  const r = await handle(req("/api/shop/abcdef"), { ...env, STRIPE_SECRET_KEY: "sk_live_x" });
  assert.equal(r.status, 500);
  assert.match((await r.json()).error, /TEST key/);
});
