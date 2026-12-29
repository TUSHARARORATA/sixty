# Sixty ⏱️ — describe a business, get paid in sixty seconds

**Live app:** https://tushararorata.github.io/sixty/  ·  **API:** https://sixty-api.tushararorata.workers.dev/api/health

Sixty turns one sentence into a business that can take money:

1. **Describe** — "Home bakery in Indiranagar selling eggless custom cakes".
2. **AI designs the shop** — name, brand colour, three offers as a price ladder (entry, core, premium/monthly), local prices, and a "why this price" note for the owner. The owner can change any price.
3. **Launch on Stripe** — one click creates real Stripe **Products** and **Prices** (one-time and monthly subscriptions) and a public shop page with a QR code.
4. **Get paid** — anyone scans the QR, pays through **Stripe Checkout**, and the owner's revenue board updates within seconds. A clock shows the time from idea to first payment.
5. **Grow** — the **AI growth coach** reads the shop's real Stripe sales, gives three next moves, and designs one new offer. One click adds it to Stripe and the shop.

Runs in **Stripe test mode** (card `4242 4242 4242 4242`). The server refuses live keys.

## How it is built

| Part | What |
|---|---|
| `docs/` | Static web app on GitHub Pages: `index.html` (maker + live board), `shop.html` (customer shop), `qr.js` (tiny QR encoder, no libraries) |
| `worker/api.mjs` | The whole API, zero dependencies, raw HTTPS to the Claude API and the Stripe API. Runs on Cloudflare Workers and in the local Node server |
| AI | Claude (`claude-opus-5-6`, structured JSON output) via the Claude API or Vertex AI when a Claude credential is set; otherwise free-tier Gemini (`gemini-3.1-flash-lite`, then backups) with a JSON schema. The screen names whichever is running |
| Stripe | Products, Prices with `lookup_key`, Checkout Sessions (payment + subscription), Checkout Session list for the board |
| Storage | **None.** Stripe is the database: offers are found by lookup key, orders are completed Checkout Sessions tagged with the shop id |

Shop-changing calls (design, launch, coach, add offer) need a maker code, so strangers can't spend the API credits. Buying and viewing a shop are public.

## Run locally

```bash
cp keys.example .env                 # add a Stripe TEST secret key + a Claude key, or a free Gemini key
echo "sixty-$(openssl rand -hex 3)" > .maker-code
node scripts/server.mjs           # http://localhost:8787
node --test worker/test/          # offline tests (fake Claude + Stripe)
```

Deploy the API: `scripts/deploy_worker.sh`, then `scripts/push_secrets.sh` (reads `.env` and `.maker-code`, prints nothing secret).

Built with Claude Code (Anthropic's coding agent).
