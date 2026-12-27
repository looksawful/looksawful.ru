type RateLimit = {
  limit(options: { key: string }): Promise<{ success: boolean }>;
};

type Env = {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  CONTACT_IP_LIMIT?: RateLimit;
  CONTACT_TOTAL_LIMIT?: RateLimit;
};

const allowedOrigins = new Set(["https://looksawful.ru", "https://www.looksawful.ru"]);
const maxBodyBytes = 16_384;
const contactPattern = /^(?:@[a-zA-Z0-9_]{4,32}|[^\s@]+@[^\s@]+\.[^\s@]+)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function configured(env: Env): env is Required<Env> {
  return Boolean(env.TELEGRAM_BOT_TOKEN && /^-?\d+$/.test(env.TELEGRAM_CHAT_ID ?? "") &&
    env.CONTACT_IP_LIMIT && env.CONTACT_TOTAL_LIMIT);
}

function respond(status: number, body: object | null, origin: string | null): Response {
  const headers = new Headers({
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
    vary: "Origin",
  });
  if (origin && allowedOrigins.has(origin)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "POST, OPTIONS");
    headers.set("access-control-allow-headers", "Content-Type");
  }
  if (status === 429) headers.set("retry-after", "60");
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

async function readBody(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > maxBodyBytes || !request.body) {
    throw new Error("body");
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) {
        await reader.cancel();
        throw new Error("body");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text);
  } finally {
    reader.releaseLock();
  }
}

function parseInquiry(value: unknown) {
  if (!isRecord(value)) return null;
  const { name, contact, message, page, website } = value;
  if (typeof name !== "string" || typeof contact !== "string" ||
      typeof message !== "string" || typeof page !== "string" || website !== "") return null;
  const cleanName = name.trim();
  const cleanContact = contact.trim();
  const cleanMessage = message.trim();
  if (cleanName.length > 120 || /[\r\n]/.test(cleanName) ||
      cleanContact.length > 254 || !contactPattern.test(cleanContact) ||
      !cleanMessage || cleanMessage.length > 3000 ||
      page.length > 400 || !/^\/(?!\/)[^?#\s]*$/.test(page)) return null;
  return { name: cleanName, contact: cleanContact, message: cleanMessage, page };
}

export async function handleContact(request: Request, env: Env, send: typeof fetch = fetch): Promise<Response> {
  const { pathname } = new URL(request.url);
  const origin = request.headers.get("origin");
  const reply = (status: number, body: object | null) => respond(status, body, origin);
  if (pathname === "/health" && request.method === "GET") {
    return reply(configured(env) ? 200 : 503, { ok: configured(env) });
  }
  if (pathname !== "/api/contact") return reply(404, { ok: false });
  if (!origin || !allowedOrigins.has(origin)) return reply(403, { ok: false });
  if (request.method === "OPTIONS") return reply(204, null);
  if (request.method !== "POST") return reply(405, { ok: false });
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return reply(415, { ok: false });
  }
  if (!configured(env)) return reply(503, { ok: false });
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip) return reply(403, { ok: false });

  try {
    if (!(await env.CONTACT_IP_LIMIT.limit({ key: ip })).success) {
      return reply(429, { ok: false });
    }
  } catch {
    return reply(503, { ok: false });
  }

  let inquiry;
  try {
    inquiry = parseInquiry(await readBody(request));
  } catch {
    return reply(400, { ok: false });
  }
  if (!inquiry) return reply(400, { ok: false });

  try {
    if (!(await env.CONTACT_TOTAL_LIMIT.limit({ key: "all" })).success) {
      return reply(429, { ok: false });
    }
    const contact = inquiry.contact.startsWith("@")
      ? "https://t.me/" + inquiry.contact.slice(1)
      : inquiry.contact;
    const message = [
      "Новое сообщение с LooksAwful",
      "Имя: " + (inquiry.name || "не указано"),
      "Контакт: " + inquiry.contact + (contact !== inquiry.contact ? " (" + contact + ")" : ""),
      "Страница: https://www.looksawful.ru" + inquiry.page,
      "",
      inquiry.message,
    ].join("\n");
    const result = await send("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: message,
        link_preview_options: { is_disabled: true },
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data: unknown = await result.json();
    if (!result.ok || !isRecord(data) || data.ok !== true) return reply(502, { ok: false });
    return reply(200, { ok: true });
  } catch {
    return reply(502, { ok: false });
  }
}

export default { fetch: (request: Request, env: Env) => handleContact(request, env) };
