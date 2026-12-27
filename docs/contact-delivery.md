# Contact form delivery

The existing contact form sends a text inquiry from the browser to the owner's Telegram chat. The visitor can leave a Telegram username or an email address for a personal reply; Telegram does not receive messages from the visitor's account. No inbox database or bot conversation UI is required.

## Why this architecture

- The site is served by GitHub Pages from the protected `prod` branch, so it cannot store credentials or run the Bot API call. The dedicated Cloudflare Worker and custom domain `contact.looksawful.ru` do not require changing the site's existing DNS or hosting.
- The public endpoint accepts only the two canonical site origins and a bounded JSON inquiry. Origin checks are not bot authentication; two Cloudflare rate-limit bindings and a honeypot reduce abuse. Rate counters are per Cloudflare location, not globally exact. No inquiry data is stored by the Worker.
- Telegram Bot API [sendMessage](https://core.telegram.org/bots/api#sendmessage) returns an explicit success response. The form clears its session draft only after that acknowledgement. The worker sends plain text with links disabled for preview; the Bot API text length limit is 4096 characters.
- Sensitive form fields opt out of [Metrica session replay field recording](https://yandex.com/support/metrica/en/webvisor/settings). The site's privacy page explains Telegram delivery and the local draft.
- The person owning the destination Telegram chat must first start the bot. See [Telegram bot introduction](https://core.telegram.org/bots#how-are-bots-different-from-users).

## Deployment

Worker source: `server/contact/worker.ts`. Compile to an ES module (Node 24's `stripTypeScriptTypes` can strip the erasable types; do not bundle into the site). Configure the Worker:

| Binding | Type |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Secret |
| `TELEGRAM_CHAT_ID` | Secret (numeric chat ID) |
| `CONTACT_IP_LIMIT` | Rate limit: 3 requests per 60 seconds per IP |
| `CONTACT_TOTAL_LIMIT` | Rate limit: 20 requests per 60 seconds per Cloudflare location |

Use an independent namespace per rate-limit binding, a new Worker named `looksawful-contact`, and the custom domain above. Do not reuse the media-desk Worker. Disable workers.dev and preview URLs. See [Worker custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/), [secret bindings](https://developers.cloudflare.com/workers/configuration/secrets/) and [rate limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).

Create a separate bot via [BotFather](https://t.me/BotFather), then open the new bot and send `/start` from the account that should receive inquiries. Retrieve the private chat ID using [getUpdates](https://core.telegram.org/bots/api#getupdates) from a trusted local terminal. Keep the token and chat ID in the Worker secret settings; never put them in the site, GitHub, command history, or public logs. The bot needs no incoming webhook for one-way notifications.

## Verify and release

- `node --test test/contact-delivery.test.mjs` checks the HTTP/Telegram contract with an injected provider.
- Test the browser form against successful, failed and rate-limited responses, including mobile layout.
- `GET https://contact.looksawful.ru/health` returns 503 until all required bindings exist. A 200 only means configured, not that Telegram delivery works.
- Send one synthetic inquiry from the site to the configured Telegram chat and confirm receipt and reply contact. Only then promote the exact site candidate through existing production gates.
- For rollback, revert the form change through the usual release workflow. The separate Worker can be disabled independently, with the original site hosting unaffected.
