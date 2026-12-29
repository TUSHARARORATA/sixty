// Sixty API: one handler used by the Cloudflare Worker and by the local Node server.
// Stripe is the only database: offers are Stripe Products/Prices found by lookup_key,
// orders are completed Checkout Sessions tagged with the shop id.
// Zero dependencies (raw HTTPS calls), so it deploys without npm install.

const MODEL = "claude-opus-5-6";
const MAX_OFFERS = 6;
const STRIPE = "https://api.stripe.com/v1";

// ---------- helpers ----------
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || "https://tushararorata.github.io,http://localhost:8787")
    .split(",").map((s) => s.trim()).filter(Boolean);
}

function corsHeaders(req, env) {
  const origin = req.headers.get("origin") || "";
  if (!allowedOrigins(env).includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type,x-maker-code",
    "vary": "origin",
  };
}

function requireMaker(req, env) {
  const code = req.headers.get("x-maker-code") || "";
  if (!env.MAKER_CODE || code !== env.MAKER_CODE) {
    throw new HttpError(401, "Maker code needed. Ask the shop owner for it.");
  }
}

// Stripe wants form-encoded bodies with bracket keys: a[b][0]=c
function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function stripe(env, method, path, body) {
  const key = env.STRIPE_SECRET_KEY || "";
  if (!key.startsWith("sk_test_")) {
    throw new HttpError(500, "Stripe key missing or not a TEST key (must start with sk_test_).");
  }
  const res = await fetch(STRIPE + path, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: body ? form(body).toString() : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new HttpError(502, `Stripe: ${data?.error?.message || res.status}`);
  return data;
}

// ---------- Claude: Vertex AI on Google Cloud (service account) or the Claude API (key) ----------
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlStr = (str) => b64url(new TextEncoder().encode(str));
let gcpToken = null; // { token, exp, email }

function serviceAccount(env) {
  try { return JSON.parse(env.GCP_SA_JSON); } catch { throw new HttpError(500, "Google service account key is not valid JSON."); }
}

async function googleAccessToken(env) {
  const sa = serviceAccount(env);
  const now = Math.floor(Date.now() / 1000);
  if (gcpToken && gcpToken.email === sa.client_email && gcpToken.exp - 120 > now) return gcpToken.token;
  const header = b64urlStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64urlStr(JSON.stringify({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/cloud-platform",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const pem = String(sa.private_key || "").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claim}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claim}.${b64url(sig)}` }),
  });
  const data = await res.json();
  if (!res.ok) throw new HttpError(502, `Google sign-in failed: ${data.error_description || data.error || res.status}`);
  gcpToken = { token: data.access_token, exp: now + (data.expires_in || 3600), email: sa.client_email };
  return gcpToken.token;
}

async function callClaudeOnce(env, body) {
  const model = env.CLAUDE_MODEL || MODEL;
  if (env.GCP_SA_JSON) {
    const sa = serviceAccount(env);
    const project = env.GCP_PROJECT || sa.project_id;
    const region = env.VERTEX_REGION || "global";
    const host = region === "global" ? "aiplatform.googleapis.com" : `${region}-aiplatform.googleapis.com`;
    const { model: _m, fallbacks: _f, ...rest } = body; // Vertex: model goes in the URL; no server-side fallbacks there
    return fetch(`https://${host}/v1/projects/${project}/locations/${region}/publishers/anthropic/models/${model}:rawPredict`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await googleAccessToken(env)}` },
      body: JSON.stringify({ anthropic_version: "vertex-2023-10-16", ...rest }),
    });
  }
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(500, "No Claude access set up (Google service account or Claude API key).");
  return fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2026-10-21",
      "anthropic-beta": "server-side-fallback-2026-07-01",
    },
    body: JSON.stringify({ ...body, model }),
  });
}

// ---------- Gemini (free tier, Google AI Studio key) ----------
const GEMINI_MODELS = ["gemini-3.1-flash-lite", "gemini-3-flash-preview", "gemini-3.5-flash"];
function geminiSchema(x) { // Gemini's JSON-schema subset: drop keys it may not accept
  if (Array.isArray(x)) return x.map(geminiSchema);
  if (x && typeof x === "object") {
    const o = {};
    for (const [k, v] of Object.entries(x)) if (k !== "additionalProperties") o[k] = geminiSchema(v);
    return o;
  }
  return x;
}
async function gemini(env, system, user, schema) {
  const models = (env.GEMINI_MODELS ? env.GEMINI_MODELS.split(",") : GEMINI_MODELS).map((m) => m.trim()).filter(Boolean);
  let last = "no model answered";
  for (const model of models) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: geminiSchema(schema) },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { last = `${model}: ${data?.error?.message || res.status}`; continue; } // quota or overload: try the next model
    const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    try { return JSON.parse(text); } catch { last = `${model}: unreadable answer`; }
  }
  throw new HttpError(502, `Gemini: ${last}`);
}

function provider(env) {
  if (env.GCP_SA_JSON) return "Claude (Vertex AI)";
  if (env.ANTHROPIC_API_KEY) return "Claude";
  if (env.GEMINI_API_KEY) return "Gemini";
  return "none";
}

// One entry point: Claude when a Claude credential is set, otherwise free-tier Gemini.
async function ai(env, system, user, schema, maxTokens) {
  if (!env.GCP_SA_JSON && !env.ANTHROPIC_API_KEY && env.GEMINI_API_KEY) return gemini(env, system, user, schema);
  return claude(env, system, user, schema, maxTokens);
}

async function claude(env, system, user, schema, maxTokens = 4000) {
  const body = {
    model: env.CLAUDE_MODEL || MODEL,
    max_tokens: maxTokens,
    output_config: { effort: "low", format: { type: "json_schema", schema } },
    fallbacks: "default",
    system,
    messages: [{ role: "user", content: user }],
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await callClaudeOnce(env, body);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || (Array.isArray(data) ? data[0]?.error?.message : "") || res.status;
      throw new HttpError(502, `Claude: ${msg}`);
    }
    if (data.stop_reason === "schema_enforcement_failed") continue; // documented: resend can succeed
    if (data.stop_reason === "refusal") throw new HttpError(422, "Claude declined this request. Try describing the business differently.");
    if (data.stop_reason === "max_tokens") throw new HttpError(502, "Claude's answer was cut off. Try a shorter description.");
    const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    try { return JSON.parse(text); } catch { /* retry once */ }
  }
  throw new HttpError(502, "Claude's answer could not be read. Please try again.");
}

const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
const lookupKey = (id, i) => `sixty_${id}_${i}`;

let accountCache = null;
async function account(env) {
  if (!accountCache) {
    const a = await stripe(env, "GET", "/account");
    accountCache = { currency: (a.default_currency || "usd").toLowerCase(), country: a.country || "" };
  }
  return accountCache;
}

// Currencies Stripe treats as zero-decimal (amounts are whole units).
const ZERO_DECIMAL = new Set(["jpy", "krw", "vnd", "clp", "pyg", "xaf", "xof", "ugx", "rwf", "kmf", "gnf", "mga", "bif", "djf", "vuv", "xpf"]);
const toMinor = (amount, cur) => Math.round(Number(amount) * (ZERO_DECIMAL.has(cur) ? 1 : 100));
const toMajor = (minor, cur) => minor / (ZERO_DECIMAL.has(cur) ? 1 : 100);

// ---------- AI: design a shop ----------
const OFFER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "pitch", "price", "billing", "why"],
  properties: {
    name: { type: "string", description: "Short offer name, max 40 characters" },
    pitch: { type: "string", description: "One customer-facing sentence, max 110 characters" },
    price: { type: "number", description: "Price in the shop currency's major unit (e.g. rupees), realistic for the local market" },
    billing: { type: "string", enum: ["one_time", "monthly"] },
    why: { type: "string", description: "One short sentence for the OWNER: why this price and offer" },
  },
};
const SHOP_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["shop_name", "tagline", "emoji", "accent", "audience", "offers", "launch_tip"],
  properties: {
    shop_name: { type: "string", description: "Brandable shop name, max 28 characters" },
    tagline: { type: "string", description: "Max 70 characters" },
    emoji: { type: "string", description: "One emoji that fits the business" },
    accent: { type: "string", description: "Hex colour like #1f7a5c that suits the brand and is dark enough for white text" },
    audience: { type: "string", description: "Who buys, in one short phrase" },
    offers: { type: "array", items: OFFER_SCHEMA, description: "Exactly 3 offers: an easy entry offer, a core offer, and a premium or recurring offer" },
    launch_tip: { type: "string", description: "One concrete thing the owner should do today to get the first 10 buyers, max 160 characters" },
  },
};

async function generate(req, env) {
  requireMaker(req, env);
  const { description } = await req.json();
  const desc = clean(description, 400);
  if (desc.length < 8) throw new HttpError(400, "Describe the business in a sentence.");
  const { currency, country } = await account(env);
  const system =
    "You are a pricing and offer designer for tiny businesses (solo founders, home businesses, local services, creators). " +
    "Given one line about a business, design a small sellable catalogue: exactly 3 offers forming a ladder " +
    "(a low-risk entry offer, the core offer, and a premium or monthly offer). Prices must be realistic for the stated location " +
    `(default India) and are in ${currency.toUpperCase()}. Use 'monthly' only where a subscription genuinely makes sense. ` +
    "Write plainly and warmly; no hype words, no claims you cannot know (no ratings, no 'award-winning'). " +
    "Never invent health, legal or financial guarantees.";
  const shop = await ai(env, system, `Business: ${desc}\nStripe account country: ${country || "unknown"}`, SHOP_SCHEMA);
  shop.offers = (shop.offers || []).slice(0, 3);
  return json({ shop, currency, ai: provider(env) });
}

// ---------- Stripe: launch a shop ----------
function validHex(c) { return /^#[0-9a-fA-F]{6}$/.test(c || "") ? c : "#1f5f8b"; }

async function createOffer(env, id, index, offer, shopMeta, currency) {
  const product = await stripe(env, "POST", "/products", {
    name: clean(offer.name, 60) || `Offer ${index + 1}`,
    description: clean(offer.pitch, 200) || undefined,
    metadata: { sixty_shop: id, sixty_index: index, ...(index === 0 ? shopMeta : {}) },
  });
  const amount = toMinor(Math.max(1, Number(offer.price) || 1), currency);
  const price = await stripe(env, "POST", "/prices", {
    product: product.id,
    currency,
    unit_amount: amount,
    lookup_key: lookupKey(id, index),
    transfer_lookup_key: "true",
    ...(offer.billing === "monthly" ? { recurring: { interval: "month" } } : {}),
    metadata: { sixty_shop: id, why: clean(offer.why, 300) },
  });
  return { product, price };
}

async function launch(req, env) {
  requireMaker(req, env);
  const { shop } = await req.json();
  if (!shop || !Array.isArray(shop.offers) || !shop.offers.length) throw new HttpError(400, "Nothing to launch.");
  const { currency } = await account(env);
  const id = newId();
  const shopMeta = {
    shop_name: clean(shop.shop_name, 40),
    tagline: clean(shop.tagline, 120),
    emoji: clean(shop.emoji, 8),
    accent: validHex(shop.accent),
    audience: clean(shop.audience, 120),
    launch_tip: clean(shop.launch_tip, 300),
    created: new Date().toISOString(),
  };
  const offers = shop.offers.slice(0, 3);
  // First offer carries the shop details; create it first, the rest in parallel.
  await createOffer(env, id, 0, offers[0], shopMeta, currency);
  await Promise.all(offers.slice(1).map((o, i) => createOffer(env, id, i + 1, o, shopMeta, currency)));
  return json({ id });
}

async function loadShop(env, id) {
  if (!/^[a-z0-9]{6}$/.test(id)) throw new HttpError(400, "Bad shop id.");
  const q = new URLSearchParams();
  for (let i = 0; i < MAX_OFFERS; i++) q.append("lookup_keys[]", lookupKey(id, i));
  q.append("expand[]", "data.product");
  q.append("limit", String(MAX_OFFERS));
  const res = await stripe(env, "GET", `/prices?${q}`);
  const prices = res.data.filter((p) => p.active).sort(
    (a, b) => Number(a.product.metadata.sixty_index) - Number(b.product.metadata.sixty_index));
  if (!prices.length) throw new HttpError(404, "Shop not found.");
  const head = prices.find((p) => p.product.metadata.shop_name)?.product.metadata || {};
  return {
    id,
    name: head.shop_name || "Shop",
    tagline: head.tagline || "",
    emoji: head.emoji || "🛍️",
    accent: validHex(head.accent),
    audience: head.audience || "",
    launch_tip: head.launch_tip || "",
    currency: prices[0].currency,
    offers: prices.map((p) => ({
      index: Number(p.product.metadata.sixty_index),
      name: p.product.name,
      pitch: p.product.description || "",
      price: toMajor(p.unit_amount, p.currency),
      billing: p.recurring ? "monthly" : "one_time",
      why: p.metadata.why || "",
      price_id: p.id,
      ai_added: p.product.metadata.sixty_ai_added === "1",
    })),
  };
}

async function getShop(env, id) {
  const shop = await loadShop(env, id);
  shop.offers.forEach((o) => delete o.why); // owner-only notes stay off the public page
  delete shop.launch_tip;
  return json({ shop });
}

function safeReturnBase(env, base) {
  try {
    const u = new URL(base);
    if (allowedOrigins(env).includes(u.origin)) return u.origin + u.pathname.replace(/[^/]*$/, "");
  } catch { /* fall through */ }
  return allowedOrigins(env)[0] + "/sixty/";
}

async function checkout(req, env) {
  const { id, index, return_base } = await req.json();
  const shop = await loadShop(env, String(id || ""));
  const offer = shop.offers.find((o) => o.index === Number(index));
  if (!offer) throw new HttpError(404, "Offer not found.");
  const base = safeReturnBase(env, return_base);
  const session = await stripe(env, "POST", "/checkout/sessions", {
    mode: offer.billing === "monthly" ? "subscription" : "payment",
    line_items: [{ price: offer.price_id, quantity: 1 }],
    billing_address_collection: "required",
    success_url: `${base}shop.html?s=${shop.id}&paid=1`,
    cancel_url: `${base}shop.html?s=${shop.id}`,
    metadata: { sixty_shop: shop.id, sixty_index: offer.index, sixty_offer: offer.name },
    ...(offer.billing === "monthly"
      ? { subscription_data: { metadata: { sixty_shop: shop.id } } }
      : { payment_intent_data: { description: `${shop.name}: ${offer.name}`, metadata: { sixty_shop: shop.id } } }),
  });
  return json({ url: session.url });
}

// ---------- Revenue board ----------
async function boardData(env, id) {
  const shop = await loadShop(env, id);
  const created = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 30;
  const orders = [];
  let starting_after;
  for (let page = 0; page < 3; page++) {
    const q = new URLSearchParams({ limit: "100", status: "complete", "created[gte]": String(created) });
    if (starting_after) q.set("starting_after", starting_after);
    const res = await stripe(env, "GET", `/checkout/sessions?${q}`);
    for (const s of res.data) {
      if (s.metadata?.sixty_shop !== id) continue;
      orders.push({
        at: s.created,
        offer: s.metadata.sixty_offer || "",
        index: Number(s.metadata.sixty_index),
        amount: toMajor(s.amount_total || 0, s.currency || shop.currency),
        city: s.customer_details?.address?.city || "",
        recurring: s.mode === "subscription",
      });
    }
    if (!res.has_more) break;
    starting_after = res.data[res.data.length - 1].id;
  }
  const by = shop.offers.map((o) => ({
    index: o.index, name: o.name, price: o.price, billing: o.billing, ai_added: o.ai_added,
    sold: orders.filter((x) => x.index === o.index).length,
  }));
  const revenue = orders.reduce((a, x) => a + x.amount, 0);
  const mrr = orders.filter((x) => x.recurring).reduce((a, x) => a + x.amount, 0);
  return { shop, orders: orders.slice(0, 20), by_offer: by, revenue, mrr, count: orders.length };
}

async function board(env, id) {
  const data = await boardData(env, id);
  data.shop.offers.forEach((o) => delete o.why);
  return json(data);
}

// ---------- AI growth coach: reads real Stripe sales, proposes one action ----------
const COACH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["read", "moves", "new_offer"],
  properties: {
    read: { type: "string", description: "One or two sentences on what the real sales numbers say. Quote the numbers. If there are no sales yet, say so." },
    moves: { type: "array", items: { type: "string" }, description: "Exactly 3 short, concrete next moves, max 110 characters each" },
    new_offer: OFFER_SCHEMA,
  },
};

async function coach(req, env) {
  requireMaker(req, env);
  const { id } = await req.json();
  const data = await boardData(env, String(id || ""));
  if (data.shop.offers.length >= MAX_OFFERS) throw new HttpError(400, "This shop already has the most offers it can hold.");
  const summary = {
    shop: { name: data.shop.name, tagline: data.shop.tagline, audience: data.shop.audience, currency: data.shop.currency },
    offers: data.by_offer.map((o) => ({ name: o.name, price: o.price, billing: o.billing, sold: o.sold })),
    total_orders: data.count, revenue: data.revenue, monthly_recurring: data.mrr,
    recent_buyer_cities: [...new Set(data.orders.map((o) => o.city).filter(Boolean))].slice(0, 5),
  };
  const system =
    "You are a blunt, practical growth coach for a tiny business. You get the REAL sales data from its Stripe account. " +
    "Read the numbers honestly (small samples are small: say so), then give 3 concrete next moves and design ONE new offer " +
    "that the data suggests (for example a bundle of the best seller, a cheaper trial, or a monthly plan). " +
    "The new offer must not duplicate an existing one. Never invent numbers that are not in the data.";
  const advice = await ai(env, system, JSON.stringify(summary), COACH_SCHEMA, 3000);
  advice.moves = (advice.moves || []).slice(0, 3);
  return json({ advice, summary, ai: provider(env) });
}

async function addOffer(req, env) {
  requireMaker(req, env);
  const { id, offer } = await req.json();
  const shop = await loadShop(env, String(id || ""));
  if (shop.offers.length >= MAX_OFFERS) throw new HttpError(400, "This shop already has the most offers it can hold.");
  const used = new Set(shop.offers.map((o) => o.index));
  let index = 0;
  while (used.has(index)) index++;
  const created = await createOffer(env, shop.id, index, offer || {}, {}, shop.currency);
  await stripe(env, "POST", `/products/${created.product.id}`, { metadata: { sixty_ai_added: "1" } });
  return json({ ok: true, index });
}

// ---------- router ----------
export async function handle(req, env) {
  const cors = corsHeaders(req, env);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const url = new URL(req.url);
  const p = url.pathname;
  try {
    let res;
    if (p === "/api/health") res = json({ ok: true, ai: provider(env), gemini_key: !!env.GEMINI_API_KEY, claude_key: !!env.ANTHROPIC_API_KEY, vertex: !!env.GCP_SA_JSON, claude_model: env.CLAUDE_MODEL || MODEL, stripe_test_key: (env.STRIPE_SECRET_KEY || "").startsWith("sk_test_"), maker_code: !!env.MAKER_CODE });
    else if (p === "/api/generate" && req.method === "POST") res = await generate(req, env);
    else if (p === "/api/launch" && req.method === "POST") res = await launch(req, env);
    else if (p === "/api/checkout" && req.method === "POST") res = await checkout(req, env);
    else if (p === "/api/coach" && req.method === "POST") res = await coach(req, env);
    else if (p === "/api/offer" && req.method === "POST") res = await addOffer(req, env);
    else if (p.startsWith("/api/shop/")) res = await getShop(env, p.slice(10));
    else if (p.startsWith("/api/board/")) res = await board(env, p.slice(11));
    else res = json({ error: "Not found" }, 404);
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const message = e instanceof HttpError ? e.message : "Something went wrong. Please try again.";
    if (!(e instanceof HttpError)) console.error(e);
    return json({ error: message }, status, cors);
  }
}
