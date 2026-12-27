import test from "node:test";
import assert from "node:assert/strict";
import { handleContact } from "../server/contact/worker.ts";

const origin = "https://www.looksawful.ru";
const draft = { name: "Test", contact: "@example_user", message: "Hello <b>world</b>", page: "/work/example/", website: "" };
const limiter = { limit: async () => ({ success: true }) };
const env = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "123", CONTACT_IP_LIMIT: limiter, CONTACT_TOTAL_LIMIT: limiter };
const request = (body = draft, headers = {}) => new Request("https://contact.looksawful.ru/api/contact", {
  method: "POST",
  headers: { origin, "content-type": "application/json", "cf-connecting-ip": "192.0.2.1", ...headers },
  body: JSON.stringify(body),
});

test("valid inquiry is delivered to the configured Telegram chat and acknowledged", async () => {
  let deliveries = 0;
  const response = await handleContact(request(), env, async (url, init) => {
    deliveries++;
    assert.equal(url, "https://api.telegram.org/bottest-token/sendMessage");
    const payload = JSON.parse(init.body);
    assert.equal(payload.chat_id, "123");
    assert.match(payload.text, /@example_user/);
    assert.match(payload.text, /Hello <b>world<\/b>/);
    assert.match(payload.text, /\/work\/example\//);
    assert.equal(payload.parse_mode, undefined);
    return Response.json({ ok: true });
  });
  assert.equal(deliveries, 1);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get("access-control-allow-origin"), origin);
});

test("preflight permits the portfolio origin, other origins cannot submit", async () => {
  const neverSend = () => { throw Error("must not send"); };
  const preflight = await handleContact(new Request("https://contact.looksawful.ru/api/contact", {
    method: "OPTIONS", headers: { origin },
  }), env, neverSend);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  const forbidden = await handleContact(request(draft, { origin: "https://example.net" }), env, neverSend);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.headers.get("access-control-allow-origin"), null);
});

test("incomplete credentials cannot acknowledge a submission", async () => {
  const response = await handleContact(request(), { ...env, TELEGRAM_BOT_TOKEN: undefined });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false });
});

test("rejects malformed, spam-filled and oversized drafts before delivery", async () => {
  let calls = 0;
  const send = async () => { calls++; return Response.json({ ok: true }); };
  for (const body of [
    { ...draft, website: "spam" },
    { ...draft, message: " " },
    { ...draft, message: "a".repeat(3001) },
    { ...draft, contact: "no-contact" },
    { ...draft, page: "/?secret=value" },
    { ...draft, message: "a".repeat(20000) },
  ]) assert.equal((await handleContact(request(body), env, send)).status, 400);
  assert.equal(calls, 0);
});

test("rate limit blocks delivery and requests can be retried after a minute", async () => {
  let calls = 0;
  const response = await handleContact(request(), {
    ...env, CONTACT_IP_LIMIT: { limit: async () => ({ success: false }) },
  }, async () => { calls++; return Response.json({ ok: true }); });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "60");
  assert.equal(calls, 0);
  const blockedInvalid = await handleContact(request({ ...draft, message: "" }), {
    ...env, CONTACT_IP_LIMIT: { limit: async () => ({ success: false }) },
  });
  assert.equal(blockedInvalid.status, 429);
});

test("Telegram failure and unknown acknowledgement never report success", async () => {
  for (const send of [
    async () => Response.json({ ok: false }),
    async () => { throw Error("network"); },
    async () => Response.json({ ok: true }, { status: 500 }),
    async () => Response.json({}),
  ]) {
    const response = await handleContact(request(), env, send);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { ok: false });
  }
});
