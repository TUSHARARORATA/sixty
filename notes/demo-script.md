# Sixty: 60-second live demo (no slides)

Setup before your slot: laptop on https://tushararorata.github.io/sixty/ (maker code already entered), browser zoom 110%, phone unlocked with the camera ready. Have a second shop already live with 2-3 test sales as a backup (open it from "Your shops on this device").

| Time | Say | Do |
|---|---|---|
| 0:00 | "Every small business owner hits the same wall: an idea, but no prices, no offers, no way to take money. Sixty turns one sentence into a business that gets paid, in a minute." | Point at the empty box |
| 0:08 | "Let's ask the room: what should we sell?" (or use: "Filter coffee cart outside a tech park in Whitefield") | Type it, click **Design my shop**. The clock starts. |
| 0:15 | "The AI is designing three offers as a price ladder: an easy first buy, the core product, and a monthly plan, with Bengaluru prices and the reason for each price." | Point at the "Why" lines. Change one price: "I stay in charge." |
| 0:25 | "One click, and these become real Stripe products, prices and a subscription." | Click **Launch on Stripe**. QR appears. |
| 0:30 | "Judge, scan this. Pay with Stripe's test card, 4242 four times." | Hand the phone over or ask a judge to scan. |
| 0:45 | "There it is: the payment lands on my board, and the clock stops: idea to paid in under a minute." | Point at the feed + clock |
| 0:50 | "Now the part I like most: the AI reads the real Stripe sales and tells me what to sell next, and one click puts that new offer live in Stripe." | Click **Ask … what to do next**, then **Add to my shop**. Refresh the phone: the "New" offer is there. |
| 0:60 | "No database: Stripe is the database. Built end to end with Claude Code; the AI designs and coaches; Stripe sells. Sixty." | Stop |

If the Wi-Fi is down: play `notes/private/sixty-demo.mp4` (fallback recording) from the laptop, offline.
If the AI is slow: keep talking over the spinner; the design takes about 10-20 seconds.
Likely judge questions:
- *Is it real Stripe?* Yes: test mode, real Stripe Products/Prices/Checkout/Subscriptions. Show the Stripe dashboard (Products tab) if asked.
- *Where is the data?* Only in Stripe (lookup keys + Checkout Session metadata).
- *What stops abuse?* A maker code guards every call that spends AI credits or changes Stripe; the server refuses live keys.
- *Business model?* Free to start; a small fee per sale through Stripe Connect is the natural next step (not built yet).
- *Which AI runs it?* Say it straight: the app runs on free-tier Gemini tonight because no Claude API credits were provided; the whole product was built with Claude Code, and the backend already supports Claude (API or Vertex). With Claude credits, it's one setting. (Only say this if asked, and never claim Claude runs it when the screen says Gemini.)
