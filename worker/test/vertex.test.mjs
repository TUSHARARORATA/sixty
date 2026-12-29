// Offline test of the Vertex AI path: throwaway RSA key, fake Google token + Vertex replies.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { handle } from "../api.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const sa = { client_email: "sixty@demo-proj.iam.gserviceaccount.com", project_id: "demo-proj", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) };
const env = { GCP_SA_JSON: JSON.stringify(sa), STRIPE_SECRET_KEY: "sk_test_fake", MAKER_CODE: "m1" };
let tokenCalls = 0, vertexUrl = "", vertexBody = null;

globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const ok = (d) => new Response(JSON.stringify(d), { status: 200 });
  if (url === "https://oauth2.googleapis.com/token") {
    tokenCalls++;
    const jwt = new URLSearchParams(init.body).get("assertion");
    const [h, c, s] = jwt.split(".");
    const v = createVerify("RSA-SHA256"); v.update(`${h}.${c}`);
    assert.ok(v.verify(publicKey, Buffer.from(s, "base64url")), "JWT signature must verify");
    const claim = JSON.parse(Buffer.from(c, "base64url"));
    assert.equal(claim.iss, sa.client_email);
    assert.equal(claim.scope, "https://www.googleapis.com/auth/cloud-platform");
    return ok({ access_token: "ya29.fake", expires_in: 3600 });
  }
  if (url.includes("aiplatform.googleapis.com")) {
    assert.equal(init.headers.authorization, "Bearer ya29.fake");
    vertexUrl = url; vertexBody = JSON.parse(init.body);
    const offers = [1, 2, 3].map((i) => ({ name: "O" + i, pitch: "p", price: 100 * i, billing: "one_time", why: "w" }));
    return ok({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ shop_name: "S", tagline: "t", emoji: "☕", accent: "#123456", audience: "a", offers, launch_tip: "x" }) }] });
  }
  if (url === "https://api.stripe.com/v1/account") return ok({ default_currency: "inr", country: "IN" });
  throw new Error("unexpected " + url);
};

const gen = () => handle(new Request("http://localhost:8787/api/generate", { method: "POST", headers: { "x-maker-code": "m1", "content-type": "application/json" }, body: JSON.stringify({ description: "Filter coffee cart in Whitefield" }) }), env);

test("Claude via Vertex AI", async () => {
  const r = await gen();
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(vertexUrl, "https://aiplatform.googleapis.com/v1/projects/demo-proj/locations/global/publishers/anthropic/models/claude-opus-5-6:rawPredict");
  assert.equal(vertexBody.anthropic_version, "vertex-2023-10-16");
  assert.equal(vertexBody.model, undefined);
  assert.equal(vertexBody.fallbacks, undefined);
  assert.equal(vertexBody.output_config.format.type, "json_schema");
  await gen();
  assert.equal(tokenCalls, 1, "Google token is cached");
});
