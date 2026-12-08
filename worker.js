/**
 * Compass AI proxy — Cloudflare Worker
 *
 * One endpoint, several jobs, all gated by the same passphrase:
 *   • chat completions, streamed straight back (text + images + tool calls)
 *   • cross-device sync of the Compass state, in Workers KV
 *   • a Notion proxy, so the assistant can read and write Navid's notes
 *   • /health, where an iPhone Shortcut drops Apple Watch data (own key)
 *   • a weekday morning briefing to Telegram, on a cron trigger
 *   • /lectio, where the Compass for Lectio Chrome extension drops his timetable
 *
 * Every credential lives here, never in the browser or the public repo.
 *
 * This file is a pipe, and the discipline is to keep it one. It validates shapes
 * and bounds sizes; it does not know what any tool does, cannot run one, and must
 * never learn. Tool names go up to the provider and tool results come back from
 * the desktop app; nothing in between is interpreted here.
 *
 * Cloudflare settings (Workers → compass-ai → Settings):
 *
 *   Secrets:
 *     QWEN_API_KEY    the provider API key
 *     APP_SECRET      the passphrase also typed into Compass on each device
 *     NOTION_TOKEN    a Notion internal integration secret (ntn_...), optional
 *     HEALTH_KEY      a long random key used only by the iPhone Health Shortcut, optional
 *     TELEGRAM_BOT_TOKEN  the Compass bot's token from @BotFather, optional
 *     TELEGRAM_CHAT_ID    his Telegram user id; with the token, turns on the
 *                         weekday 07:00 morning briefing (see below)
 *
 *   Plain variables:
 *     ALLOWED_ORIGIN  https://navidnj2007-lgtm.github.io
 *     ALLOWED_ORIGINS optional, comma-separated extra origins. The Windows
 *                     desktop shell's offline origins are allowed already.
 *     QWEN_BASE       https://qwen.aikit.club/v1
 *     QWEN_MODEL      qwen3.8-max
 *     VISION_MODEL    optional. A model that can actually see, used only for
 *                     turns the frontend marks with `vision: true`. Set it if the
 *                     chat model is text-only: computer use depends on reading
 *                     screenshots, and a blind agent does not fail loudly, it
 *                     guesses. Leave it unset and everything behaves as before.
 *
 *   Trigger events (cron):
 *     0 5,6 * * MON-FRI   the morning briefing. UTC, so it covers CET and CEST.
 *                     (Use day names: Cloudflare counts 1 as Sunday.)
 *
 *   Bindings:
 *     SYNC            KV namespace (compass_sync) — holds one record
 *     RELAY           D1 database (compass_relay), optional. With it, the
 *                     assistant is answered by Claude Code on his PC (see the
 *                     Claude relay below); AI_BACKEND=qwen goes back to QWEN_*.
 *                     It also holds the assistant's conversations (table
 *                     `chats`), so every device shows the same history.
 */

const LIMITS = {
  maxMessages: 40,
  maxCharsPerMessage: 45000,
  maxTotalChars: 120000,

  /* Raised from 1500, deliberately and for one reason.
   *
   * 1500 output tokens is comfortable for a chat reply and too small for an
   * agentic one. A turn that plans several steps, explains what it is about to
   * do, and then emits a fenced action block routinely ran past it — and the
   * failure mode is worse than a short answer, because the thing that gets cut
   * off is the end of the reply, which is exactly where the JSON lives. A
   * truncated fence does not parse, so the whole plan is silently lost rather
   * than merely abbreviated.
   *
   * This is a ceiling on how much the model MAY produce, not a spend commitment:
   * generation still stops when the reply is finished, so an ordinary two-sentence
   * answer costs exactly what it did before. Only genuinely long turns cost more,
   * and those are the ones that were being broken. */
  maxTokensOut: 8000,

  maxImages: 4,
  maxImageChars: 2400000,
  maxTotalImageChars: 6000000,
  maxStateBytes: 1500000,
  maxNotionChars: 20000,
  maxNotionOut: 14000,
  maxNotionRows: 1000,

  /* Tool schemas are capped the same way messages are, and for the same reason:
   * everything the browser can put in the request body is something a compromised
   * browser can put in the request body. The schema is forwarded to the provider
   * rather than interpreted here, so the check is about size and shape, not
   * meaning — a hundred tools with pathological JSON Schema would be a way to
   * burn the provider quota through this worker. */
  maxTools: 24,
  maxToolSchemaChars: 24000,
  maxToolCallIdChars: 128,
};

const DEFAULTS = {
  base: "https://qwen.aikit.club/v1",
  model: "qwen3.8-max",
};

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const SYNC_KEY = "compass:state";

/* ── who may call this worker ────────────────────────────────────────
   Compass now runs in three places: the browser (GitHub Pages), the Telegram
   mini app, and the Windows desktop shell. The desktop shell normally loads the
   very same GitHub Pages URL, so its requests carry the ordinary web origin and
   nothing here needs to change for it. But when it falls back to its bundled
   offline copy the page is served locally by Tauri, and the origin becomes
   tauri://localhost (or http://tauri.localhost on Windows).

   So ALLOWED_ORIGIN is still honoured exactly as before, and is still the first
   entry; it has simply grown into a list. Set ALLOWED_ORIGINS (plural) to a
   comma-separated list to add more. The desktop origins are permitted by
   default because they are not reachable by a hostile web page — a browser can
   never forge them, and only code inside the signed desktop bundle can use them.

   None of this is the real gate. The origin header is advisory: it is enforced
   by browsers, not by attackers. APP_SECRET is what actually protects this
   worker, which is why the check below is unchanged. */
const DESKTOP_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

function originList(env) {
  const out = [];
  const push = (v) => {
    String(v || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((s) => { if (!out.includes(s)) out.push(s); });
  };
  push(env.ALLOWED_ORIGIN);
  push(env.ALLOWED_ORIGINS);
  DESKTOP_ORIGINS.forEach((o) => { if (!out.includes(o)) out.push(o); });
  return out;
}

/** The origin to echo back: the caller's if we trust it, else the primary one. */
function pickOrigin(env, requestOrigin) {
  const list = originList(env);
  if (requestOrigin && list.includes(requestOrigin)) return requestOrigin;
  return env.ALLOWED_ORIGIN || list[0] || "";
}

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Compass-Secret",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(obj, status, origin) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors(origin) },
  });
}
function fail(status, message, origin) {
  return json({ error: message }, status, origin);
}

/* ── message validation ─────────────────────────────────────────────── */

function measure(content) {
  if (typeof content === "string") return { chars: content.length, imageChars: 0, images: 0 };
  if (!Array.isArray(content) || !content.length) {
    return { error: "content must be a string or a non-empty array of parts" };
  }
  if (content.length > 12) return { error: "too many parts in one message" };
  let chars = 0, imageChars = 0, images = 0;
  for (const part of content) {
    if (!part || typeof part.type !== "string") return { error: "each content part needs a type" };
    if (part.type === "text") {
      if (typeof part.text !== "string") return { error: "a text part had no text" };
      chars += part.text.length;
    } else if (part.type === "image_url") {
      const url = part.image_url && part.image_url.url;
      if (typeof url !== "string") return { error: "an image part had no url" };
      if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(url)) {
        return { error: "images must be inline data URLs (png, jpeg, webp or gif)" };
      }
      if (url.length > LIMITS.maxImageChars) return { error: "one image is too large" };
      imageChars += url.length;
      images += 1;
    } else {
      return { error: `unsupported content part: ${part.type}` };
    }
  }
  return { chars, imageChars, images };
}

/* ── tool calling ───────────────────────────────────────────────────
   Compass's own tool protocol is a fenced JSON block in the reply text, and that
   is not going away: it works on every provider, including ones with no function
   calling at all. But where a provider does support the OpenAI shape it is
   markedly more reliable than asking a model to emit valid JSON as prose, so the
   frontend probes for it and uses it when it is there.

   That means three fields have to survive the trip through here — `tools` going
   up, `tool_calls` coming back down and going up again in the next turn, and
   `tool_choice` — plus two message shapes this worker used to reject outright: an
   assistant message with `content: null` because its payload is the tool call, and
   a `role: "tool"` message carrying a result.

   Nothing here interprets a tool. The worker does not know what `win.list_files`
   is, cannot run it, and must not learn: the tool names travel to the provider and
   the results travel back from the desktop app, and this file stays a pipe. What
   it does do is bound the size and check the shape, so the browser cannot use a
   tool schema as an unmetered channel to the provider. */

function validTools(tools) {
  if (!Array.isArray(tools)) return "tools must be an array";
  if (!tools.length) return "tools was an empty array — omit it instead";
  if (tools.length > LIMITS.maxTools) return `too many tools (max ${LIMITS.maxTools})`;

  let size;
  try {
    size = JSON.stringify(tools).length;
  } catch {
    return "tools could not be serialised";
  }
  if (size > LIMITS.maxToolSchemaChars) {
    return `the tool schemas are too large (max ${LIMITS.maxToolSchemaChars} characters)`;
  }

  for (const t of tools) {
    if (!t || t.type !== "function") return "each tool needs type \"function\"";
    const fn = t.function;
    if (!fn || typeof fn.name !== "string" || !fn.name.length) {
      return "each tool needs a function name";
    }
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(fn.name)) {
      return `"${fn.name.slice(0, 32)}" is not a usable tool name`;
    }
  }
  return null;
}

function validToolChoice(choice) {
  if (typeof choice === "string") {
    return ["auto", "none", "required"].includes(choice)
      ? null
      : `tool_choice must be auto, none, required, or a named function`;
  }
  if (choice && choice.type === "function") {
    const name = choice.function && choice.function.name;
    return typeof name === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(name)
      ? null
      : "tool_choice named a function without a usable name";
  }
  return "tool_choice was not a shape this worker recognises";
}

function validToolCalls(calls) {
  if (!Array.isArray(calls) || !calls.length) return "tool_calls must be a non-empty array";
  if (calls.length > LIMITS.maxTools) return `too many tool_calls (max ${LIMITS.maxTools})`;
  for (const c of calls) {
    if (!c || typeof c.id !== "string" || !c.id.length) return "a tool_call had no id";
    if (c.id.length > LIMITS.maxToolCallIdChars) return "a tool_call id was too long";
    if (c.type !== "function") return "a tool_call was not a function call";
    const fn = c.function;
    if (!fn || typeof fn.name !== "string" || !fn.name.length) {
      return "a tool_call had no function name";
    }
    if (fn.arguments !== undefined && typeof fn.arguments !== "string") {
      return "tool_call arguments must be a JSON string";
    }
  }
  return null;
}

/* ── Notion helpers ─────────────────────────────────────────────────── */

function notionFetch(env, path, init) {
  return fetch(NOTION_API + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
      ...(init && init.headers),
    },
  });
}

/** Accept a bare id, a dashed id, or any Notion URL and return a bare 32-hex id. */
function pageId(v) {
  const m = String(v || "").match(/[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return m ? m[0].replace(/-/g, "") : "";
}

function plain(rich) {
  return Array.isArray(rich) ? rich.map((r) => (r && r.plain_text) || "").join("") : "";
}

function titleOf(obj) {
  if (!obj) return "(untitled)";
  if (Array.isArray(obj.title) && obj.title.length) return plain(obj.title) || "(untitled)";
  const props = obj.properties || {};
  for (const k of Object.keys(props)) {
    const p = props[k];
    if (p && p.type === "title") return plain(p.title) || "(untitled)";
  }
  return "(untitled)";
}

/** Flatten a list of Notion blocks into readable plain text. */
function blocksToText(blocks) {
  const out = [];
  for (const b of blocks) {
    const t = b && b.type;
    if (!t) continue;
    const d = b[t] || {};
    const txt = plain(d.rich_text);
    switch (t) {
      case "heading_1": out.push("\n# " + txt); break;
      case "heading_2": out.push("\n## " + txt); break;
      case "heading_3": out.push("\n### " + txt); break;
      case "bulleted_list_item": out.push("- " + txt); break;
      case "numbered_list_item": out.push("1. " + txt); break;
      case "to_do": out.push((d.checked ? "[x] " : "[ ] ") + txt); break;
      case "quote": out.push("> " + txt); break;
      case "callout": out.push("> " + txt); break;
      case "toggle": out.push("- " + txt); break;
      case "code": out.push("```" + (d.language || "") + "\n" + txt + "\n```"); break;
      case "equation": out.push("$$ " + (d.expression || "") + " $$"); break;
      case "child_page": out.push("[sub-page] " + (d.title || "")); break;
      case "child_database": out.push("[database] " + (d.title || "")); break;
      case "divider": out.push("---"); break;
      case "image": case "video": case "file": case "pdf":
        out.push("[" + t + (d.caption ? ": " + plain(d.caption) : "") + "]"); break;
      case "table_row":
        out.push("| " + (d.cells || []).map((c) => plain(c)).join(" | ") + " |"); break;
      default:
        if (txt) out.push(txt);
    }
  }
  return out.join("\n");
}

/** Read a page's blocks, following children one level down, capped. */
async function readPage(env, id, budget) {
  let text = "", cursor = null, guard = 0;
  while (guard++ < 6) {
    const q = new URLSearchParams({ page_size: "100" });
    if (cursor) q.set("start_cursor", cursor);
    const r = await notionFetch(env, `/blocks/${id}/children?${q}`, { method: "GET" });
    if (!r.ok) {
      const body = await r.text().catch(() => "");
      throw Object.assign(new Error(`Notion ${r.status}. ${body.slice(0, 200)}`), { status: r.status });
    }
    const j = await r.json();
    const blocks = j.results || [];
    text += (text ? "\n" : "") + blocksToText(blocks);

    // one level of nesting (toggles, columns, synced blocks)
    for (const b of blocks) {
      if (text.length >= budget) break;
      if (b.has_children && b.type !== "child_page" && b.type !== "child_database") {
        const rc = await notionFetch(env, `/blocks/${b.id}/children?page_size=100`, { method: "GET" });
        if (rc.ok) {
          const jc = await rc.json();
          const sub = blocksToText(jc.results || []);
          if (sub) text += "\n" + sub.split("\n").map((l) => "  " + l).join("\n");
        }
      }
    }
    if (text.length >= budget || !j.has_more) break;
    cursor = j.next_cursor;
  }
  return text.length > budget ? text.slice(0, budget) + "\n[...page continues]" : text;
}

/** Turn plain text into Notion blocks. Understands -, 1., # and ## only. */
function textToBlocks(text) {
  const lines = String(text).split(/\r?\n/);
  const blocks = [];
  for (const raw of lines) {
    if (blocks.length >= 90) break;
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) continue;
    let type = "paragraph", content = line;
    if (/^###\s+/.test(line)) { type = "heading_3"; content = line.replace(/^###\s+/, ""); }
    else if (/^##\s+/.test(line)) { type = "heading_2"; content = line.replace(/^##\s+/, ""); }
    else if (/^#\s+/.test(line)) { type = "heading_2"; content = line.replace(/^#\s+/, ""); }
    else if (/^[-*]\s+/.test(line)) { type = "bulleted_list_item"; content = line.replace(/^[-*]\s+/, ""); }
    else if (/^\d+[.)]\s+/.test(line)) { type = "numbered_list_item"; content = line.replace(/^\d+[.)]\s+/, ""); }
    blocks.push({
      object: "block", type,
      [type]: { rich_text: [{ type: "text", text: { content: content.slice(0, 1900) } }] },
    });
  }
  if (!blocks.length) {
    blocks.push({ object: "block", type: "paragraph", paragraph: { rich_text: [] } });
  }
  return blocks;
}

/* ── Notion databases ─────────────────────────────────────────────────
   Compass reads his subject databases and his Deadlines table as rows, and
   writes back the few things he changes from Compass (a tick, a status, a
   date). Rows come back flattened to plain values; writes accept the same
   plain values with a declared type. Nothing here knows what a "syllabus"
   is: the browser decides what the rows mean. */

/** One property value as a plain JS value, or undefined to drop it. */
function flatProp(p) {
  if (!p || typeof p.type !== "string") return undefined;
  const v = p[p.type];
  switch (p.type) {
    case "title": case "rich_text": return plain(v);
    case "select": case "status": return v ? v.name : null;
    case "multi_select": return Array.isArray(v) ? v.map((o) => o.name) : [];
    case "checkbox": return !!v;
    case "number": return typeof v === "number" ? v : null;
    case "date": return v ? { start: v.start, end: v.end || null } : null;
    case "relation": return Array.isArray(v) ? v.map((r) => String(r.id || "").replace(/-/g, "")) : [];
    case "url": case "email": case "phone_number": return v || null;
    case "created_time": case "last_edited_time": return v || null;
    case "unique_id": return v ? (v.prefix ? v.prefix + "-" : "") + v.number : null;
    case "formula":
      if (!v) return null;
      if (v.type === "date") return v.date ? { start: v.date.start, end: v.date.end || null } : null;
      return v[v.type] === undefined ? null : v[v.type];
    case "rollup":
      if (!v) return null;
      if (v.type === "number") return v.number;
      if (v.type === "date") return v.date ? { start: v.date.start, end: v.date.end || null } : null;
      return null;
    default: return undefined;
  }
}

function flatRow(page) {
  const props = {};
  for (const [name, p] of Object.entries(page.properties || {})) {
    const v = flatProp(p);
    if (v !== undefined) props[name] = v;
  }
  return {
    id: String(page.id || "").replace(/-/g, ""),
    url: page.url,
    edited: page.last_edited_time,
    props,
  };
}

/** Plain {name: {type, value}} → Notion property values. Only a few safe kinds. */
function toNotionProps(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "props must be an object" };
  const names = Object.keys(input);
  if (!names.length) return { error: "props is empty" };
  if (names.length > 12) return { error: "too many props (max 12)" };
  const out = {};
  for (const name of names) {
    if (name.length > 100) return { error: "a property name was too long" };
    const it = input[name] || {};
    const v = it.value;
    switch (it.type) {
      case "checkbox": out[name] = { checkbox: !!v }; break;
      case "status": out[name] = { status: v ? { name: String(v).slice(0, 100) } : null }; break;
      case "select": out[name] = { select: v ? { name: String(v).slice(0, 100) } : null }; break;
      case "number": out[name] = { number: v === null || v === "" ? null : Number(v) }; break;
      case "date": {
        if (v === null) { out[name] = { date: null }; break; }
        const okDate = (s) => /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(s);
        const start = String((v && v.start) || v || "");
        const end = v && typeof v === "object" && v.end ? String(v.end) : null;
        if (!okDate(start) || (end && !okDate(end))) return { error: `bad date for ${name}` };
        out[name] = { date: end ? { start, end } : { start } };
        break;
      }
      case "people": {
        const ids = (Array.isArray(v) ? v : [v]).map((x) => pageId(x)).filter(Boolean).slice(0, 5);
        out[name] = { people: ids.map((id) => ({ object: "user", id })) };
        break;
      }
      case "title": out[name] = { title: [{ type: "text", text: { content: String(v || "").slice(0, 1900) } }] }; break;
      case "rich_text": out[name] = { rich_text: [{ type: "text", text: { content: String(v || "").slice(0, 1900) } }] }; break;
      default: return { error: `type ${it.type} is not writable here` };
    }
  }
  return { props: out };
}

async function handleNotion(env, body, allowed) {
  if (!env.NOTION_TOKEN) {
    return fail(503, "Notion isn't connected yet — add NOTION_TOKEN in Cloudflare.", allowed);
  }
  const act = body.action;
  try {
    if (act === "notion.search") {
      const query = String(body.query || "").slice(0, 200);
      const payload = { query, page_size: Math.min(12, Math.max(1, body.limit || 8)) };
      if (body.kind === "page" || body.kind === "database") {
        payload.filter = { property: "object", value: body.kind };
      }
      const r = await notionFetch(env, "/search", { method: "POST", body: JSON.stringify(payload) });
      if (!r.ok) return fail(r.status, `Notion ${r.status}. ${(await r.text()).slice(0, 200)}`, allowed);
      const j = await r.json();
      return json({
        results: (j.results || []).map((x) => ({
          id: x.id, object: x.object, title: titleOf(x),
          url: x.url, edited: x.last_edited_time,
        })),
      }, 200, allowed);
    }

    if (act === "notion.read") {
      const id = pageId(body.id);
      if (!id) return fail(400, "notion.read needs a page id.", allowed);
      const meta = await notionFetch(env, `/pages/${id}`, { method: "GET" });
      let title = "(untitled)";
      if (meta.ok) title = titleOf(await meta.json());
      const text = await readPage(env, id, LIMITS.maxNotionOut);
      return json({ id, title, text }, 200, allowed);
    }

    if (act === "notion.append") {
      const id = pageId(body.id);
      const text = String(body.text || "").slice(0, LIMITS.maxNotionChars);
      if (!id) return fail(400, "notion.append needs a page id.", allowed);
      if (!text.trim()) return fail(400, "notion.append needs some text.", allowed);
      const r = await notionFetch(env, `/blocks/${id}/children`, {
        method: "PATCH",
        body: JSON.stringify({ children: textToBlocks(text) }),
      });
      if (!r.ok) return fail(r.status, `Notion ${r.status}. ${(await r.text()).slice(0, 200)}`, allowed);
      return json({ ok: true, id }, 200, allowed);
    }

    if (act === "notion.create") {
      const parent = pageId(body.parent);
      const title = String(body.title || "Untitled").slice(0, 200);
      const text = String(body.text || "").slice(0, LIMITS.maxNotionChars);
      if (!parent) return fail(400, "notion.create needs a parent page id.", allowed);
      const payload = {
        parent: { page_id: parent },
        properties: { title: { title: [{ type: "text", text: { content: title } }] } },
        children: textToBlocks(text),
      };
      const r = await notionFetch(env, "/pages", { method: "POST", body: JSON.stringify(payload) });
      if (!r.ok) return fail(r.status, `Notion ${r.status}. ${(await r.text()).slice(0, 200)}`, allowed);
      const j = await r.json();
      return json({ ok: true, id: j.id, url: j.url, title }, 200, allowed);
    }

    /* Every row of one database, flattened. `since` (ISO time) limits it to
       rows edited since then; pages are followed up to LIMITS.maxNotionRows. */
    if (act === "notion.query") {
      const id = pageId(body.id);
      if (!id) return fail(400, "notion.query needs a database id.", allowed);
      const since = typeof body.since === "string" && /^\d{4}-\d{2}-\d{2}T/.test(body.since) ? body.since : null;
      const rows = [];
      let cursor = null;
      do {
        const payload = { page_size: 100 };
        if (cursor) payload.start_cursor = cursor;
        if (since) payload.filter = { timestamp: "last_edited_time", last_edited_time: { on_or_after: since } };
        const r = await notionFetch(env, `/databases/${id}/query`, { method: "POST", body: JSON.stringify(payload) });
        if (!r.ok) return fail(r.status, `Notion ${r.status}. ${(await r.text()).slice(0, 200)}`, allowed);
        const j = await r.json();
        for (const p of j.results || []) if (p && p.object === "page") rows.push(flatRow(p));
        cursor = j.has_more && j.next_cursor ? j.next_cursor : null;
      } while (cursor && rows.length < LIMITS.maxNotionRows);
      return json({ id, rows, more: !!cursor }, 200, allowed);
    }

    /* A database's title and the names, types and options of its properties. */
    if (act === "notion.db") {
      const id = pageId(body.id);
      if (!id) return fail(400, "notion.db needs a database id.", allowed);
      const r = await notionFetch(env, `/databases/${id}`, { method: "GET" });
      if (!r.ok) return fail(r.status, `Notion ${r.status}. ${(await r.text()).slice(0, 200)}`, allowed);
      const j = await r.json();
      const props = {};
      for (const [name, p] of Object.entries(j.properties || {})) {
        const conf = p[p.type] || {};
        props[name] = { type: p.type };
        if (Array.isArray(conf.options)) props[name].options = conf.options.map((o) => o.name);
      }
      return json({ id, title: plain(j.title) || "(untitled)", url: j.url, props }, 200, allowed);
    }

    /* Change a few properties of one row. Never archives or deletes. */
    if (act === "notion.update") {
      const id = pageId(body.id);
      if (!id) return fail(400, "notion.update needs a page id.", allowed);
      const conv = toNotionProps(body.props);
      if (conv.error) return fail(400, conv.error, allowed);
      const r = await notionFetch(env, `/pages/${id}`, { method: "PATCH", body: JSON.stringify({ properties: conv.props }) });
      if (!r.ok) return fail(r.status, `Notion ${r.status}. ${(await r.text()).slice(0, 200)}`, allowed);
      return json({ ok: true, row: flatRow(await r.json()) }, 200, allowed);
    }

    /* Add one row to a database. */
    if (act === "notion.add") {
      const db = pageId(body.db);
      if (!db) return fail(400, "notion.add needs a database id.", allowed);
      const conv = toNotionProps(body.props);
      if (conv.error) return fail(400, conv.error, allowed);
      const r = await notionFetch(env, "/pages", {
        method: "POST",
        body: JSON.stringify({ parent: { database_id: db }, properties: conv.props }),
      });
      if (!r.ok) return fail(r.status, `Notion ${r.status}. ${(await r.text()).slice(0, 200)}`, allowed);
      return json({ ok: true, row: flatRow(await r.json()) }, 200, allowed);
    }
  } catch (e) {
    return fail(502, `Notion request failed: ${e.message}`, allowed);
  }
  return fail(400, `Unknown Notion action: ${act}`, allowed);
}

/* ── Claude relay ─────────────────────────────────────────────────────
 * Compass's assistant can be answered by Claude Code on Navid's PC, inside
 * the Compass Widgets app and with his own Claude login. The PC sits behind
 * a home router, so nothing can call it; it long-polls here for work
 * instead (relay.take). A chat request becomes a row in D1 (binding RELAY);
 * the PC claims it, writes the answer as it streams (relay.part, relay.done)
 * and this worker streams it back to the browser as the same OpenAI-style
 * SSE the provider used to send, so the browser can't tell the difference.
 * D1 rather than KV because it is strongly consistent: a new KV key can take
 * a minute to show up elsewhere, which is useless for a chat.
 * Bind a D1 database as RELAY to turn it on; AI_BACKEND=qwen switches back.
 * The relay only carries text. The PC runs Claude with every tool switched
 * off, so a message can make it write an answer and nothing else. */

let relayReady = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function useRelay(env) {
  return !!env.RELAY && String(env.AI_BACKEND || "claude").toLowerCase() !== "qwen";
}
async function relayInit(env) {
  if (relayReady) return;
  await env.RELAY.batch([
    env.RELAY.prepare("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, created INTEGER, status TEXT, req TEXT, out TEXT, err TEXT, updated INTEGER)"),
    env.RELAY.prepare("CREATE TABLE IF NOT EXISTS agents (k TEXT PRIMARY KEY, seen INTEGER, info TEXT)"),
  ]);
  relayReady = true;
}
async function relayAgent(env) {
  await relayInit(env);
  const r = await env.RELAY.prepare("SELECT seen, info FROM agents WHERE k = 'pc'").first();
  if (!r) return null;
  let info = {};
  try { info = JSON.parse(r.info || "{}"); } catch {}
  return { seen: r.seen, online: Date.now() - r.seen < 70000, model: info.model || null, version: info.version || null };
}

/* The PC's side: wait for a job, report progress, finish it. */
async function handleRelay(env, body, allowed) {
  if (!env.RELAY) return fail(503, "The Claude relay isn't set up: bind a D1 database as RELAY.", allowed);
  await relayInit(env);
  const now = Date.now();
  if (body.action === "relay.take") {
    const info = JSON.stringify({ model: String(body.model || "").slice(0, 60), version: String(body.version || "").slice(0, 30) });
    await env.RELAY.prepare("INSERT INTO agents (k, seen, info) VALUES ('pc', ?, ?) ON CONFLICT(k) DO UPDATE SET seen = excluded.seen, info = excluded.info").bind(now, info).run();
    if (Math.random() < 0.05) await env.RELAY.prepare("DELETE FROM jobs WHERE created < ?").bind(now - 3600000).run();
    const until = now + Math.min(22000, Math.max(0, Number(body.wait) || 0));
    for (;;) {
      const j = await env.RELAY.prepare("SELECT id, req FROM jobs WHERE status = 'new' AND created > ? ORDER BY created LIMIT 1").bind(Date.now() - 120000).first();
      if (j) {
        const c = await env.RELAY.prepare("UPDATE jobs SET status = 'run', updated = ? WHERE id = ? AND status = 'new'").bind(Date.now(), j.id).run();
        if (c.meta && c.meta.changes === 1) return json({ job: { id: j.id, req: JSON.parse(j.req) } }, 200, allowed);
        continue;
      }
      if (Date.now() + 2000 > until) break;
      await sleep(2000);
    }
    return json({ job: null }, 200, allowed);
  }
  const id = String(body.id || "").slice(0, 64);
  if (!id) return fail(400, "A relay update needs the job id.", allowed);
  const out = String(body.out || "").slice(0, 200000);
  if (body.action === "relay.part") {
    await env.RELAY.prepare("UPDATE jobs SET out = ?, updated = ? WHERE id = ? AND status = 'run'").bind(out, now, id).run();
    return json({ ok: true }, 200, allowed);
  }
  if (body.action === "relay.done") {
    const err = body.err ? String(body.err).slice(0, 600) : null;
    await env.RELAY.prepare("UPDATE jobs SET out = ?, err = ?, status = 'done', updated = ? WHERE id = ?").bind(out, err, now, id).run();
    return json({ ok: true }, 200, allowed);
  }
  return fail(400, "Unknown relay action.", allowed);
}

/* The browser's side: one chat turn, answered by the PC. */
async function relayChat(env, ctx, body, messages, stream, allowed, origin) {
  const ag = await relayAgent(env);
  if (!ag || !ag.online) {
    return fail(503, "Claude is offline. The assistant answers through Claude Code on your PC: switch the PC on and open Compass Widgets (it answers from the tray).", allowed);
  }
  /* The browser's tool-calling check: answer at once, without bothering the PC.
     No tool call in the reply tells it to use the text action format. */
  if (body.tool_choice === "required" && body.stream === false) {
    return json({ choices: [{ index: 0, message: { role: "assistant", content: "Tool calls go through the text action format here." }, finish_reason: "stop" }] }, 200, allowed);
  }
  const req = { messages, model: typeof body.model === "string" ? body.model.slice(0, 64) : null };
  let enc = JSON.stringify(req);
  if (enc.length > 1800000) {
    req.messages = messages.map((m) => Array.isArray(m.content)
      ? { ...m, content: m.content.map((p) => (p && p.type === "image_url" ? { type: "text", text: "[an image was too large to pass on]" } : p)) }
      : m);
    enc = JSON.stringify(req);
  }
  const id = crypto.randomUUID();
  await env.RELAY.prepare("INSERT INTO jobs (id, created, status, req, out, err, updated) VALUES (?, ?, 'new', ?, '', NULL, ?)").bind(id, Date.now(), enc, Date.now()).run();
  const poll = () => env.RELAY.prepare("SELECT status, out, err FROM jobs WHERE id = ?").bind(id).first();
  const MAX = 42; /* D1 allows 50 queries per request on the free plan */

  if (!stream) {
    for (let i = 0; i < MAX; i++) {
      await sleep(i < 3 ? 1200 : 2000);
      const r = await poll();
      if (r && r.status === "done") {
        const content = r.out || (r.err ? "Claude couldn't answer: " + r.err : "");
        return json({ id: "chatcmpl-" + id, object: "chat.completion", model: "claude", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] }, 200, allowed);
      }
    }
    return fail(504, "Claude didn't answer in time.", allowed);
  }

  const ts = new TransformStream();
  const w = ts.writable.getWriter();
  const te = new TextEncoder();
  const chunk = (delta, finish) => "data: " + JSON.stringify({
    id: "chatcmpl-" + id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "claude",
    choices: [{ index: 0, delta, finish_reason: finish || null }],
  }) + "\n\n";
  const run = (async () => {
    let sent = 0;
    try {
      await w.write(te.encode(chunk({ role: "assistant", content: "" })));
      for (let i = 0; i < MAX; i++) {
        await sleep(i < 3 ? 1200 : 2000);
        const r = await poll();
        if (!r) break;
        const out = r.out || "";
        if (out.length > sent) { await w.write(te.encode(chunk({ content: out.slice(sent) }))); sent = out.length; }
        else await w.write(te.encode(": waiting\n\n"));
        if (r.status === "done") {
          if (r.err && !out) await w.write(te.encode(chunk({ content: "Claude couldn't answer: " + r.err })));
          await w.write(te.encode(chunk({}, "stop") + "data: [DONE]\n\n"));
          await w.close();
          return;
        }
      }
      await w.write(te.encode(chunk({ content: sent ? "\n\n(Claude took too long, so this answer stops here.)" : "Claude didn't answer in time. Is the PC awake?" }) + chunk({}, "stop") + "data: [DONE]\n\n"));
      await w.close();
    } catch (e) {
      try { await w.abort(e); } catch {}
    }
  })();
  if (ctx && ctx.waitUntil) ctx.waitUntil(run);
  return new Response(ts.readable, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store", ...cors(allowed || origin) },
  });
}

/* ── Lectio (the Compass for Lectio Chrome extension) ─────────────────
 * Lectio sits behind MitID, so nothing here can log in. The extension runs in
 * his own logged-in Chrome: whenever he opens Lectio it reads four weeks of
 * timetable and his hand-ins and POSTs them to /lectio. Every Compass then
 * picks them up with lectio.get. The extension's key only writes this one
 * record. It is derived from APP_SECRET (HMAC), so there is no new secret to
 * set up: Compass, which knows the passphrase, asks for it with lectio.token
 * and hands it to the extension when he opens Compass in the same Chrome. */
const LECTIO_KV = "compass:lectio";
const LECTIO_MAX_BODY = 600000;

async function lectioToken(env) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(String(env.APP_SECRET || "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode("compass-lectio-push-v1"));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The shape the bookmarklet and the extension both send, bounded. */
function lectioClean(d) {
  if (!d || d.v !== 1 || !Array.isArray(d.lessons) || !/^\d{4}-\d{2}-\d{2}$/.test(d.from || "") || !/^\d{4}-\d{2}-\d{2}$/.test(d.to || "")) return null;
  const s = (x, n) => String(x == null ? "" : x).slice(0, n);
  const lessons = d.lessons.filter((x) => x && /^\d{4}-\d{2}-\d{2}$/.test(x.d) && /^\d{2}:\d{2}$/.test(x.s) && /^\d{2}:\d{2}$/.test(x.e)).slice(0, 800)
    .map((x) => ({ d: x.d, s: x.s, e: x.e, team: s(x.team, 80), topic: s(x.topic, 160), room: s(x.room, 60), hw: s(x.hw, 800), status: x.status === "cancelled" || x.status === "changed" ? x.status : "" }));
  const tasks = (Array.isArray(d.tasks) ? d.tasks : []).filter((x) => x && x.t).slice(0, 300)
    .map((x) => ({ team: s(x.team, 80), t: s(x.t, 200), d: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(x.d || "") ? x.d : "", done: !!x.done }));
  return { v: 1, from: d.from, to: d.to, lessons, tasks };
}

async function handleLectioPush(request, env) {
  const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors("*") };
  const out = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: h });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors("*") });
  if (request.method !== "POST") return out({ error: "Use POST." }, 405);
  if (!env.APP_SECRET || !env.SYNC) return out({ error: "The worker isn't set up for sync yet." }, 503);
  const text = await request.text();
  if (text.length > LECTIO_MAX_BODY) return out({ error: "That is more Lectio data than expected." }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return out({ error: "Body must be JSON." }, 400); }
  if (!sameSecret(String(body.token || ""), await lectioToken(env))) return out({ error: "Wrong Lectio key. Open Compass in this Chrome once to pair the extension again." }, 401);
  const data = lectioClean(body.data);
  if (!data) return out({ error: "That didn't look like Lectio data." }, 400);
  if (!data.lessons.length) return out({ error: "No lessons were read, so nothing was saved." }, 422);
  const rec = { at: new Date().toISOString(), agent: String(body.agent || "").slice(0, 40), data };
  await env.SYNC.put(LECTIO_KV, JSON.stringify(rec));
  return out({ ok: true, at: rec.at, lessons: data.lessons.length, tasks: data.tasks.length });
}

async function handleLectio(env, body, allowed) {
  if (!env.SYNC) return fail(503, "Sync isn't set up — the KV binding is missing.", allowed);
  if (body.action === "lectio.token") return json({ token: await lectioToken(env) }, 200, allowed);
  const raw = await env.SYNC.get(LECTIO_KV);
  if (!raw) return json({ at: null }, 200, allowed);
  try { return json(JSON.parse(raw), 200, allowed); } catch { return json({ at: null }, 200, allowed); }
}

/* ── sync ───────────────────────────────────────────────────────────── */

async function handleSync(env, body, allowed) {
  if (!env.SYNC) {
    return fail(503, "Sync isn't set up — the KV binding is missing.", allowed);
  }
  const raw = await env.SYNC.get(SYNC_KEY);
  const stored = raw ? JSON.parse(raw) : null;

  if (body.action === "sync.get") {
    if (!stored) return json({ rev: 0, state: null }, 200, allowed);
    return json(stored, 200, allowed);
  }

  // sync.put
  const state = body.state;
  if (!state || typeof state !== "object") return fail(400, "sync.put needs a state object.", allowed);
  const encoded = JSON.stringify(state);
  if (encoded.length > LIMITS.maxStateBytes) {
    return fail(413, "That backup is too large to sync.", allowed);
  }
  const baseRev = typeof body.rev === "number" ? body.rev : -1;
  const currentRev = stored ? stored.rev : 0;

  if (!body.force && baseRev !== currentRev) {
    return json({
      conflict: true, rev: currentRev,
      updatedAt: stored ? stored.updatedAt : null,
      device: stored ? stored.device : null,
      state: stored ? stored.state : null,
    }, 409, allowed);
  }

  const record = {
    rev: currentRev + 1,
    updatedAt: new Date().toISOString(),
    device: String(body.device || "a device").slice(0, 40),
    state,
  };
  await env.SYNC.put(SYNC_KEY, JSON.stringify(record));
  return json({ ok: true, rev: record.rev, updatedAt: record.updatedAt }, 200, allowed);
}

/* ── assistant conversations, the same on every device ─────────────────
 * One row per conversation in the relay's D1 database. `u` is when the row
 * last changed here, so a device asks only for what moved since it last
 * looked. A delete leaves a tombstone (`gone` = when), so deleting on the
 * phone removes the chat from the laptop too instead of the laptop sending
 * it back. Merging is per conversation: the newer copy wins, but messages
 * another device added after this one last saw the chat are kept, so using
 * the assistant on two devices at once never loses a turn. */
const CHATS = { maxBytes: 1500000, maxPut: 60, maxGone: 200, page: 60 };
let chatsTable = false;

function chatId(v) {
  const id = String(v || "");
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : "";
}
function chatMsgKey(m) { return (m && m.role) + "|" + ((m && m.at) || 0); }

/* Keep a conversation under D1's row limit: drop pictures first, then the
   oldest turns. */
function chatBody(rec) {
  const size = (o) => new TextEncoder().encode(JSON.stringify(o)).length;
  if (size(rec) <= CHATS.maxBytes) return JSON.stringify(rec);
  rec.messages = rec.messages.map((m) => (m.chips ? { ...m, chips: m.chips.map((c) => ({ name: c && c.name, thumb: null })) } : m));
  while (rec.messages.length > 2 && size(rec) > CHATS.maxBytes) rec.messages = rec.messages.slice(2);
  return JSON.stringify(rec);
}

async function handleChats(env, body, allowed) {
  if (!env.RELAY) return fail(503, "Chat history sync needs the D1 database bound as RELAY.", allowed);
  const db = env.RELAY;
  if (!chatsTable) {
    await db.batch([
      db.prepare("CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, at INTEGER, u INTEGER, gone INTEGER, body TEXT)"),
      db.prepare("CREATE INDEX IF NOT EXISTS chats_u ON chats (u, id)"),
    ]);
    chatsTable = true;
  }

  if (body.action === "chats.get") {
    const since = Math.max(0, Number(body.since) || 0);
    const cur = body.cursor && typeof body.cursor === "object" ? body.cursor : null;
    const q = cur
      ? db.prepare("SELECT id, at, u, gone, body FROM chats WHERE u > ? OR (u = ? AND id > ?) ORDER BY u, id LIMIT ?")
          .bind(Number(cur.u) || 0, Number(cur.u) || 0, chatId(cur.id), CHATS.page)
      : db.prepare("SELECT id, at, u, gone, body FROM chats WHERE u > ? ORDER BY u, id LIMIT ?").bind(since, CHATS.page);
    const rows = (await q.all()).results || [];
    const last = rows[rows.length - 1];
    return json({ now: Date.now(), rows, next: rows.length === CHATS.page ? { u: last.u, id: last.id } : null }, 200, allowed);
  }

  // chats.put — { chats:[{id,title,mode,at,base,messages}], gone:[{id,at}] }
  const now = Date.now();
  const put = (Array.isArray(body.chats) ? body.chats : []).slice(0, CHATS.maxPut).filter((c) => c && chatId(c.id));
  const gone = (Array.isArray(body.gone) ? body.gone : []).slice(0, CHATS.maxGone).filter((g) => g && chatId(g.id));
  const ids = put.map((c) => chatId(c.id)).concat(gone.map((g) => chatId(g.id)));
  const have = {};
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await db.prepare("SELECT id, at, gone, body FROM chats WHERE id IN (" + part.map(() => "?").join(",") + ")").bind(...part).all();
    for (const row of r.results || []) have[row.id] = row;
  }

  const stmts = [], results = [];
  for (const c of put) {
    const id = chatId(c.id), at = Number(c.at) || 0, base = Number(c.base) || 0;
    const row = have[id];
    if (row && row.gone && row.gone >= at) { results.push({ id, gone: row.gone }); continue; }
    let msgs = (Array.isArray(c.messages) ? c.messages : []).filter((m) => m && (m.role === "user" || m.role === "assistant"));
    let title = String(c.title || "").slice(0, 300), merged = false;
    if (row && row.body && !row.gone && (row.at || 0) > base) {
      let old = null;
      try { old = JSON.parse(row.body); } catch { old = null; }
      if (old && Array.isArray(old.messages)) {
        const mine = new Set(msgs.map(chatMsgKey));
        const extra = old.messages.filter((m) => m && (m.at || 0) > base && !mine.has(chatMsgKey(m)));
        if (extra.length) { msgs = msgs.concat(extra).sort((a, b) => (a.at || 0) - (b.at || 0)); merged = true; }
        if (!title && old.title) title = old.title;
      }
    }
    const finalAt = Math.max(at, row && !row.gone ? row.at || 0 : 0);
    const rec = { id, title, mode: String(c.mode || "advise").slice(0, 24), at: finalAt, messages: msgs };
    stmts.push(db.prepare("INSERT INTO chats (id, at, u, gone, body) VALUES (?, ?, ?, NULL, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, u = excluded.u, gone = NULL, body = excluded.body")
      .bind(id, finalAt, now, chatBody(rec)));
    results.push({ id, at: finalAt, merged });
  }
  for (const g of gone) {
    const id = chatId(g.id), when = Number(g.at) || now;
    const row = have[id];
    // Changed on another device after it was deleted here: that change wins.
    if (row && !row.gone && (row.at || 0) > when) { results.push({ id, kept: true, at: row.at }); continue; }
    stmts.push(db.prepare("INSERT INTO chats (id, at, u, gone, body) VALUES (?, ?, ?, ?, NULL) ON CONFLICT(id) DO UPDATE SET u = excluded.u, gone = excluded.gone, body = NULL")
      .bind(id, when, now, when));
    results.push({ id, gone: when });
  }
  if (stmts.length) await db.batch(stmts);
  if (Math.random() < 0.02) {
    await db.prepare("DELETE FROM chats WHERE gone IS NOT NULL AND u < ?").bind(now - 120 * 86400000).run();
  }
  return json({ ok: true, now, results }, 200, allowed);
}

/* ── Apple Health (via an iPhone Shortcut) ─────────────────────────────
 *
 * The Watch syncs into the Health app on the iPhone. A personal automation
 * in Shortcuts reads the last few days from Health and POSTs them here:
 *
 *   POST <worker url>/health
 *   X-Health-Key: <HEALTH_KEY>          (a second secret, write-only scope)
 *   { "sleep": "...", "steps": "...", "energy": "...", "exercise": "...",
 *     "rhr": "...", "hrv": "..." }
 *
 * Each field is text, one sample per line: value;unit;start;end (dates in
 * ISO 8601). Values in any locale are accepted (8.432 / 8,432 / 62,5).
 * The worker boils the samples down to one small record per day and keeps
 * 400 days in KV under compass:health. Compass reads it with health.get,
 * behind the normal passphrase. HEALTH_KEY can only add data, never read.
 */
const HEALTH_KEY_KV = "compass:health";
const HEALTH_DAYS = 400;
const HEALTH_MAX_BODY = 400000;

function sameSecret(a, b) {
  a = String(a || ""); b = String(b || "");
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** "8.432", "8,432", "8 432", "62,5", "1.234,5" -> number. `big` = counts that are never fractional. */
function healthNum(raw, big) {
  let s = String(raw || "").replace(/[\s  '’]/g, "").replace(/[^0-9.,\-]/g, "");
  if (!s) return NaN;
  const hasDot = s.indexOf(".") > -1, hasComma = s.indexOf(",") > -1;
  if (hasDot && hasComma) {
    const dec = s.lastIndexOf(".") > s.lastIndexOf(",") ? "." : ",";
    s = s.split(dec === "." ? "," : ".").join("").replace(",", ".");
  } else if (hasDot || hasComma) {
    const sep = hasDot ? "." : ",";
    const parts = s.split(sep);
    if (parts.length > 2) s = parts.join("");
    else if (big && parts[1].length === 3) s = parts.join("");
    else s = parts.join(".");
  }
  return parseFloat(s);
}

function healthLocal(ms, tz) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const g = (t) => (f.find((x) => x.type === t) || {}).value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, hm: `${g("hour")}:${g("minute")}` };
}

function healthLines(v) {
  if (Array.isArray(v)) v = v.join("\n");
  return String(v || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 6000)
    .map((l) => {
      const p = l.split(";").map((x) => x.trim());
      if (p.length === 3) p.splice(1, 0, "");
      const start = Date.parse(p[2]), end = Date.parse(p[3] || p[2]);
      return { v: p[0], unit: (p[1] || "").toLowerCase(), start, end };
    })
    .filter((x) => !isNaN(x.start));
}

function sleepKind(v) {
  const s = String(v).toLowerCase();
  if (/awake|vågen|vaagen|wach|réveil|despierto/.test(s)) return "awake";
  if (/in ?bed|i seng|im bett|au lit|en cama/.test(s)) return "inbed";
  if (/deep|dyb|tief|profond|profundo/.test(s)) return "deep";
  if (/\brem\b/.test(s)) return "rem";
  if (/core|kerne|kern|essentiel|principal/.test(s)) return "core";
  return "asleep";
}

function unionMinutes(iv) {
  iv = iv.filter((x) => x[1] > x[0]).sort((a, b) => a[0] - b[0]);
  let tot = 0, cs = -1, ce = -1;
  for (const [s, e] of iv) {
    if (s > ce) { if (ce > cs) tot += ce - cs; cs = s; ce = e; }
    else if (e > ce) ce = e;
  }
  if (ce > cs) tot += ce - cs;
  return Math.round(tot / 60000);
}

function healthDigest(body, tz) {
  const days = {};
  const day = (k) => (days[k] = days[k] || {});

  // sleep: a night belongs to the day you wake up (anything ending before 18:00)
  const nights = {};
  for (const x of healthLines(body.sleep)) {
    if (isNaN(x.end) || x.end <= x.start || x.end - x.start > 20 * 3600000) continue;
    const k = healthLocal(x.end + 6 * 3600000, tz).date;
    (nights[k] = nights[k] || []).push({ kind: sleepKind(x.v), s: x.start, e: x.end });
  }
  for (const k of Object.keys(nights)) {
    const n = nights[k];
    const asleep = n.filter((x) => x.kind !== "awake" && x.kind !== "inbed");
    const inbed = n.filter((x) => x.kind === "inbed");
    const sum = (kind) => Math.round(n.filter((x) => x.kind === kind).reduce((a, x) => a + (x.e - x.s), 0) / 60000);
    let min = unionMinutes(asleep.map((x) => [x.s, x.e]));
    const bedMin = unionMinutes(inbed.map((x) => [x.s, x.e]));
    const src = asleep.length ? asleep : inbed;
    if (!min && bedMin) min = Math.max(0, bedMin - sum("awake"));
    if (!min) continue;
    const first = Math.min(...src.map((x) => x.s)), last = Math.max(...src.map((x) => x.e));
    day(k).sleep = {
      min, deep: sum("deep"), rem: sum("rem"), core: sum("core"), awake: sum("awake"),
      inbed: bedMin, bed: healthLocal(first, tz).hm, wake: healthLocal(last, tz).hm,
      staged: asleep.some((x) => x.kind === "deep" || x.kind === "rem" || x.kind === "core"),
    };
  }

  // daily totals
  const totals = { steps: [true, 1], energy: [true, 1], exercise: [false, 1] };
  for (const key of Object.keys(totals)) {
    const acc = {};
    for (const x of healthLines(body[key])) {
      let v = healthNum(x.v, totals[key][0]);
      if (!isFinite(v) || v < 0) continue;
      if (key === "energy" && /kj/.test(x.unit)) v = v / 4.184;
      if (key === "exercise" && /^(s|sec)/.test(x.unit)) v = v / 60;
      if (key === "exercise" && /^(h|hr)/.test(x.unit)) v = v * 60;
      const k = healthLocal(x.start, tz).date;
      acc[k] = (acc[k] || 0) + v;
    }
    for (const k of Object.keys(acc)) day(k)[key] = Math.round(acc[k]);
  }

  // daily averages
  const avgs = { rhr: [25, 200], hrv: [3, 300] };
  for (const key of Object.keys(avgs)) {
    const acc = {};
    for (const x of healthLines(body[key])) {
      const v = healthNum(x.v, false);
      if (!isFinite(v) || v < avgs[key][0] || v > avgs[key][1]) continue;
      const k = healthLocal(x.start, tz).date;
      (acc[k] = acc[k] || []).push(v);
    }
    for (const k of Object.keys(acc)) {
      const a = acc[k];
      day(k)[key] = Math.round(a.reduce((s, v) => s + v, 0) / a.length * 10) / 10;
      day(k)[key + "N"] = a.length;
    }
  }
  return days;
}

function healthMerge(old, add) {
  const out = Object.assign({}, old);
  for (const k of Object.keys(add)) {
    const o = Object.assign({}, out[k] || {}), n = add[k];
    if (n.sleep && (!o.sleep || n.sleep.min >= o.sleep.min)) o.sleep = n.sleep;
    for (const f of ["steps", "energy", "exercise"]) if (n[f] != null) o[f] = Math.max(o[f] || 0, n[f]);
    for (const f of ["rhr", "hrv"]) if (n[f] != null && (n[f + "N"] || 0) >= (o[f + "N"] || 0)) { o[f] = n[f]; o[f + "N"] = n[f + "N"]; }
    o.at = new Date().toISOString();
    out[k] = o;
  }
  const keys = Object.keys(out).sort();
  while (keys.length > HEALTH_DAYS) delete out[keys.shift()];
  return out;
}

function hm(min) { return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m`; }

async function handleHealthPush(request, env) {
  const plainJson = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  if (request.method !== "POST") return plainJson({ error: "Use POST." }, 405);
  if (!env.HEALTH_KEY) return plainJson({ error: "Add the HEALTH_KEY secret in Cloudflare first." }, 503);
  if (!sameSecret(request.headers.get("X-Health-Key"), env.HEALTH_KEY)) return plainJson({ error: "Wrong or missing X-Health-Key." }, 401);
  if (!env.SYNC) return plainJson({ error: "The SYNC KV binding is missing." }, 503);
  const text = await request.text();
  if (text.length > HEALTH_MAX_BODY) return plainJson({ error: "Too much data in one go. Use a shorter date range." }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return plainJson({ error: "Body must be JSON." }, 400); }
  const tz = typeof body.tz === "string" && /^[A-Za-z_]+\/[A-Za-z_]+$/.test(body.tz) ? body.tz : (env.HEALTH_TZ || "Europe/Copenhagen");
  let add;
  try { add = healthDigest(body || {}, tz); } catch (e) { return plainJson({ error: `Could not read the samples: ${e.message}` }, 400); }
  const raw = await env.SYNC.get(HEALTH_KEY_KV);
  const rec = raw ? JSON.parse(raw) : { days: {} };
  rec.days = healthMerge(rec.days || {}, add);
  rec.updatedAt = new Date().toISOString();
  rec.pushes = (rec.pushes || 0) + 1;
  await env.SYNC.put(HEALTH_KEY_KV, JSON.stringify(rec));
  const today = healthLocal(Date.now(), tz).date, t = rec.days[today] || {};
  const bits = [];
  if (t.sleep) bits.push(`Slept ${hm(t.sleep.min)}`);
  if (t.rhr) bits.push(`resting HR ${Math.round(t.rhr)}`);
  if (t.hrv) bits.push(`HRV ${Math.round(t.hrv)} ms`);
  return plainJson({ ok: true, days: Object.keys(add).length, summary: bits.length ? bits.join(" · ") : "Saved. Nothing for today yet." });
}

async function handleHealth(env, body, allowed) {
  if (!env.SYNC) return fail(503, "Sync isn't set up — the KV binding is missing.", allowed);
  if (body.action === "health.clear") {
    await env.SYNC.delete(HEALTH_KEY_KV);
    return json({ ok: true }, 200, allowed);
  }
  const raw = await env.SYNC.get(HEALTH_KEY_KV);
  const rec = raw ? JSON.parse(raw) : { days: {} };
  return json({ ok: true, keySet: !!env.HEALTH_KEY, updatedAt: rec.updatedAt || null, days: rec.days || {} }, 200, allowed);
}

/* ── morning briefing on Telegram ──────────────────────────────────────
 *
 * Weekdays at 07:00 Copenhagen time the worker sends Navid one short
 * Telegram message built from the synced state and the Watch data: the
 * readiness call (same rules as call() on the Health page), the first class
 * today, today's study blocks, Leitner topics due, and hand-ins due within
 * 72 hours, with a button that opens Compass.
 *
 * Cron trigger (Settings → Trigger events): 0 5,6 * * MON-FRI, in UTC. One of the
 * two runs is 07:00 in Copenhagen whether or not it's summer time; the other
 * sees the wrong local hour and does nothing. compass:briefing in KV records
 * the last send, so he never gets it twice in a day.
 *
 * Secrets: TELEGRAM_BOT_TOKEN (from @BotFather) and TELEGRAM_CHAT_ID (his
 * Telegram user id, which is also the id of his private chat with the bot).
 */
const BRIEF_KV = "compass:briefing";
const BRIEF_TZ = "Europe/Copenhagen";
const BRIEF_HOUR = 7;
const COMPASS_URL = "https://navidnj2007-lgtm.github.io/compass/";
const BRIEF_SUB = { ma: "Maths", ke: "Chemistry", fy: "Physics", da: "Danish", eo: "Economics", fa: "Persian", th: "TOK" };
const BRIEF_CALL = {
  push: ["🟢", "Push", "well rested, so take on a timed paper or new content."],
  pace: ["🟡", "Pace it", "hardest block first, 10–15 min breaks, done by 22:00."],
  protect: ["🔴", "Protect", "keep the hours but go light: review and flashcards, bed by 22:30."],
};

function briefLocal(ms, tz) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const g = (t) => (f.find((x) => x.type === t) || {}).value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, hour: +g("hour"), min: +g("minute"), dow: g("weekday") };
}
function bAdd(k, n) { const d = new Date(k + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function bDiff(a, b) { return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5); }
function bDay(k) { return new Date(k + "T12:00:00Z").toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }); }
function bMins(t) { const p = String(t || "").split(":"); return (+p[0]) * 60 + (+p[1] || 0); }
function bEsc(s) { return String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])); }
function bClip(s, n) { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; }
function bMedian(a) { a = a.slice().sort((x, y) => x - y); const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }

/** The Health page's call(), on the worker's copy of the data. */
function briefReadiness(health, state, today) {
  const days = (health && health.days) || {};
  const D = (k) => days[k] || null;
  const base = (field, k) => {
    const a = [];
    for (let i = 1; i <= 30; i++) { const w = D(bAdd(k, -i)); if (w && w[field] != null) a.push(+w[field]); }
    return a.length >= 5 ? bMedian(a) : null;
  };
  const latest = (field) => {
    for (let i = 0; i < 3; i++) { const k = bAdd(today, -i), w = D(k); if (w && w[field] != null) return { k, v: +w[field] }; }
    return null;
  };
  let sleep = null;
  const w = D(today), sd = state && state.days && state.days[today];
  if (w && w.sleep && w.sleep.min) sleep = w.sleep.min;
  else if (sd && +sd.sleep > 0) sleep = +sd.sleep * 60;
  const r = latest("rhr"), v = latest("hrv");
  const br = r ? base("rhr", r.k) : null, bv = v ? base("hrv", v.k) : null;
  const strain = (v && bv ? v.v < bv * 0.8 : false) || (r && br ? r.v > br + 5 : false);
  let call;
  if (!sleep && !v && !r) call = null;
  else if (sleep && (sleep < 360 || (sleep < 420 && strain))) call = "protect";
  else if ((sleep && sleep < 420) || strain) call = "pace";
  else call = "push";
  return { call, sleep, hrv: v ? v.v : null, hrvBase: bv, rhr: r ? r.v : null, rhrBase: br };
}

/** Today's classes from Lectio, with his edits from the Week planner applied. */
function briefLessons(state, today) {
  const L = state.lectio, plan = state.plan || {}, edits = (plan.lessonEdits && typeof plan.lessonEdits === "object") ? plan.lessonEdits : {};
  const out = [];
  if (L && Array.isArray(L.lessons)) for (const x of L.lessons) {
    if (!x) continue;
    const ed = edits[`L:${x.d}|${x.s}|${x.sub}`] || {};
    if (ed.deleted) continue;
    out.push({ d: ed.d || x.d, s: ed.s || x.s, e: ed.e || x.e, sub: ed.sub || x.sub, status: ed.status || x.status || "planned", room: x.room || "" });
  }
  for (const x of Array.isArray(plan.extraLessons) ? plan.extraLessons : []) {
    if (x) out.push({ d: x.d, s: x.s, e: x.e, sub: x.sub, status: x.status || "planned", room: "" });
  }
  const covered = !!(L && L.from && L.to && today >= L.from && today <= L.to);
  return { covered, list: out.filter((l) => l.d === today && l.status !== "cancelled").sort((a, b) => bMins(a.s) - bMins(b.s)) };
}

/**
 * The message itself. `state` is S as synced (compass:state's .state), `health`
 * the compass:health record, `now` epoch ms. Returns Telegram HTML, 6 lines.
 */
function buildBriefing(state, health, now, tz) {
  state = state && typeof state === "object" ? state : {};
  const loc = briefLocal(now, tz || BRIEF_TZ), today = loc.date, nowMin = loc.hour * 60 + loc.min;
  const lines = [];

  // 1–2. readiness
  const rd = briefReadiness(health, state, today), c = rd.call && BRIEF_CALL[rd.call];
  lines.push(c ? `${c[0]} <b>${bEsc(bDay(today))} · ${c[1]}</b>: ${bEsc(c[2])}` : `☀️ <b>${bEsc(bDay(today))}</b>`);
  const hb = [];
  if (rd.sleep) hb.push(`${hm(Math.round(rd.sleep))} sleep`);
  if (rd.hrv != null) hb.push(`HRV ${Math.round(rd.hrv)} ms${rd.hrvBase ? ` (usual ${Math.round(rd.hrvBase)})` : ""}`);
  if (rd.rhr != null) hb.push(`resting HR ${Math.round(rd.rhr)}${rd.rhrBase ? ` (usual ${Math.round(rd.rhrBase)})` : ""}`);
  lines.push(hb.length ? `💤 ${hb.join(" · ")}` : "💤 No sleep or heart data from your Watch yet");

  // 3. first class
  const ls = briefLessons(state, today);
  if (ls.list.length) {
    const f = ls.list[0], last = ls.list.reduce((m, l) => (bMins(l.e) > bMins(m.e) ? l : m), f);
    lines.push(`🏫 First class ${bEsc(f.s)} ${bEsc(BRIEF_SUB[f.sub] || "lesson")}${f.room ? `, room ${bEsc(f.room)}` : ""}`
      + ` · ${ls.list.length} lesson${ls.list.length === 1 ? "" : "s"}, done ${bEsc(last.e)}`);
  } else {
    lines.push(ls.covered ? "🏫 No classes today" : "🏫 Timetable not imported for today. Tap your Lectio bookmark");
  }

  // 4. study blocks
  const blocks = ((state.plan && Array.isArray(state.plan.blocks)) ? state.plan.blocks : [])
    .filter((b) => b && b.d === today && !b.done).sort((a, b) => bMins(a.s) - bMins(b.s));
  if (blocks.length) {
    const tot = blocks.reduce((s, b) => s + Math.max(0, bMins(b.e) - bMins(b.s)), 0);
    const shown = blocks.slice(0, 3).map((b) => `${bEsc(b.s)} ${bEsc(bClip(b.t, 34))}`);
    if (blocks.length > 3) shown.push(`+${blocks.length - 3} more`);
    lines.push(`📚 Study ${hm(tot).replace(/^0h /, "")}: ${shown.join(" · ")}`);
  } else {
    lines.push("📚 No study blocks planned today");
  }

  // 5. Leitner
  const subs = {};
  for (const s of Array.isArray(state.subjects) ? state.subjects : []) if (s && s.id) subs[s.id] = String(s.name || "").replace(/\s+(HL|SL|A|B)(\s.*)?$/i, "").replace(/^Maths AA$/i, "Maths");
  const due = (Array.isArray(state.rev) ? state.rev : []).filter((r) => r && r.reps > 0 && (!r.next || r.next <= today));
  if (due.length) {
    const by = {};
    for (const r of due) { const n = subs[r.s] || "Other"; by[n] = (by[n] || 0) + 1; }
    const parts = Object.keys(by).sort((a, b) => by[b] - by[a]).map((n) => `${bEsc(n)} ${by[n]}`);
    lines.push(`🔁 ${due.length} revision topic${due.length === 1 ? "" : "s"} due: ${parts.slice(0, 3).join(", ")}${parts.length > 3 ? ", …" : ""}`);
  } else {
    lines.push("🔁 No revision due");
  }

  // 6. hand-ins and deadlines in the next 72 h
  const soon = [], seen = {};
  const add = (title, date, time) => {
    const key = String(title || "").toLowerCase().replace(/[^a-z0-9æøå]+/g, "");
    if (!key || seen[key]) return;
    // A deadline with a date and no time is due some time that day: it counts until the day ends,
    // and is in range if the day starts within 72 h.
    const start = bDiff(today, date) * 1440 + (time ? bMins(time) : 0) - nowMin;
    const end = time ? start : start + 1440;
    if (end < 0 || start > 72 * 60) return;
    seen[key] = 1;
    soon.push({ title, date, time });
  };
  let overdue = 0;
  for (const m of Array.isArray(state.ms) ? state.ms : []) {
    if (!m || m.done || !/^\d{4}-\d{2}-\d{2}$/.test(m.date || "")) continue;
    if (m.date < today) { if (bDiff(m.date, today) <= 14) overdue++; continue; }
    add(m.title, m.date, "");
  }
  for (const t of (state.lectio && Array.isArray(state.lectio.tasks)) ? state.lectio.tasks : []) {
    const mm = t && !t.done && /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(t.d || "");
    // Lectio titles start with the team code ("3i daBHL: …"); the subject's name reads better.
    const name = String(t.t || "").replace(/^\d\w*\s+[^:]{1,20}:\s*/, "");
    if (mm) add(BRIEF_SUB[t.s] && name !== t.t ? `${BRIEF_SUB[t.s]}: ${name}` : t.t, mm[1], mm[2]);
  }
  soon.sort((a, b) => (a.date + (a.time || "99")).localeCompare(b.date + (b.time || "99")));
  const when = (x) => {
    const dd = bDiff(today, x.date), day = dd === 0 ? "today" : dd === 1 ? "tomorrow" : bDay(x.date).split(" ")[0];
    return x.time ? `${day} ${x.time}` : day;
  };
  const od = overdue ? ` · ${overdue} overdue` : "";
  if (soon.length) {
    const shown = soon.slice(0, 3).map((x) => `${bEsc(bClip(x.title, 40))} (${when(x)})`);
    if (soon.length > 3) shown.push(`+${soon.length - 3} more`);
    lines.push(`⏰ Due in 72 h: ${shown.join(" · ")}${od}`);
  } else {
    lines.push(`⏰ Nothing due in the next 72 h${od}`);
  }
  return lines.join("\n");
}

function tgError(env, e) {
  const t = env.TELEGRAM_BOT_TOKEN;
  let s = String((e && e.message) || e || "unknown error");
  if (t) s = s.split(t).join("…");
  return s.slice(0, 300);
}

async function tgSend(env, text) {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const app = env.COMPASS_URL || COMPASS_URL;
  const send = async (button) => {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: String(env.TELEGRAM_CHAT_ID).trim(), text, parse_mode: "HTML", reply_markup: { inline_keyboard: [[button]] } }),
    });
    const j = await r.json().catch(() => ({}));
    return { ok: !!j.ok, desc: j.description || `HTTP ${r.status}` };
  };
  // A web_app button opens Compass as the bot's Mini App, but only in a private chat; anywhere else, a plain link.
  let res = await send({ text: "Open Compass", web_app: { url: app } });
  if (!res.ok && /button|web_?app/i.test(res.desc)) res = await send({ text: "Open Compass", url: app });
  if (!res.ok) throw new Error(`Telegram said: ${res.desc}`);
}

/** Cron entry (force=false) and the "send a test" button (force=true). */
async function runBriefing(env, now, force) {
  const loc = briefLocal(now, BRIEF_TZ);
  if (!env.SYNC) return { ok: false, err: "The SYNC KV binding is missing." };
  const prevRaw = await env.SYNC.get(BRIEF_KV);
  const prev = prevRaw ? JSON.parse(prevRaw) : {};
  const rec = Object.assign({}, prev);
  if (!force) {
    rec.ran = new Date(now).toISOString();
    if (loc.dow === "Sat" || loc.dow === "Sun" || loc.hour !== BRIEF_HOUR || prev.sent === loc.date) {
      // The other UTC run (wrong side of summer time) or a repeat: note that the trigger is alive, nothing else.
      if (!prev.ran || Date.parse(prev.ran) < now - 6 * 3600000) await env.SYNC.put(BRIEF_KV, JSON.stringify(rec));
      return { ok: true, skipped: true };
    }
  }
  let res;
  try {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) throw new Error("Add the TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID secrets first.");
    const [sRaw, hRaw] = await Promise.all([env.SYNC.get(SYNC_KEY), env.SYNC.get(HEALTH_KEY_KV)]);
    const state = sRaw ? (JSON.parse(sRaw).state || {}) : {};
    const health = hRaw ? JSON.parse(hRaw) : { days: {} };
    await tgSend(env, buildBriefing(state, health, now, BRIEF_TZ));
    res = { ok: true };
    rec.at = new Date(now).toISOString();
    if (!force) rec.sent = loc.date;
    rec.err = null;
  } catch (e) {
    res = { ok: false, err: tgError(env, e) };
    rec.err = res.err; rec.errAt = new Date(now).toISOString();
  }
  rec.test = !!force;
  await env.SYNC.put(BRIEF_KV, JSON.stringify(rec));
  return res;
}

async function handleBriefing(env, body, allowed) {
  if (!env.SYNC) return fail(503, "Sync isn't set up — the KV binding is missing.", allowed);
  if (body.action === "briefing.preview") {
    const [sRaw, hRaw] = await Promise.all([env.SYNC.get(SYNC_KEY), env.SYNC.get(HEALTH_KEY_KV)]);
    const state = sRaw ? (JSON.parse(sRaw).state || {}) : {};
    return json({ ok: true, text: buildBriefing(state, hRaw ? JSON.parse(hRaw) : { days: {} }, Date.now(), BRIEF_TZ) }, 200, allowed);
  }
  const r = await runBriefing(env, Date.now(), true);
  return r.ok ? json({ ok: true }, 200, allowed) : fail(502, r.err, allowed);
}

async function briefingCaps(env) {
  let last = null;
  try { const raw = env.SYNC && await env.SYNC.get(BRIEF_KV); last = raw ? JSON.parse(raw) : null; } catch {}
  return { token: !!env.TELEGRAM_BOT_TOKEN, chat: !!env.TELEGRAM_CHAT_ID, at: (last && last.at) || null, ran: (last && last.ran) || null, err: (last && last.err) || null, errAt: (last && last.errAt) || null };
}

/* ── entry point ────────────────────────────────────────────────────── */

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runBriefing(env, event.scheduledTime || Date.now(), false));
  },


  async fetch(request, env, ctx) {
    const route = new URL(request.url).pathname.replace(/\/+$/, "");
    if (route === "/health") return handleHealthPush(request, env);
    if (route === "/lectio") return handleLectioPush(request, env);
    const origin = request.headers.get("Origin") || "";
    /* `allowed` is what gets echoed in Access-Control-Allow-Origin and passed to
       every helper below, exactly as before — but it now reflects which of the
       permitted origins actually called, so the desktop shell's offline mode
       gets a usable CORS header instead of the web one. */
    const allowed = pickOrigin(env, origin);
    const list = originList(env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors(allowed || origin) });
    }
    if (request.method !== "POST") return fail(405, "Use POST.", allowed);
    if (origin && list.length && !list.includes(origin)) return fail(403, "Origin not allowed.", allowed);

    if (!env.APP_SECRET) return fail(500, "Worker is missing APP_SECRET.", allowed);
    const given = request.headers.get("X-Compass-Secret") || "";
    if (!sameSecret(given, env.APP_SECRET)) {
      return fail(401, "Wrong or missing passphrase.", allowed);
    }

    let body;
    try { body = await request.json(); }
    catch { return fail(400, "Body must be JSON.", allowed); }

    const act = body.action;

    if (act === "sync.get" || act === "sync.put") return handleSync(env, body, allowed);
    if (act === "chats.get" || act === "chats.put") return handleChats(env, body, allowed);
    if (typeof act === "string" && act.indexOf("notion.") === 0) return handleNotion(env, body, allowed);
    if (act === "health.get" || act === "health.clear") return handleHealth(env, body, allowed);
    if (act === "relay.take" || act === "relay.part" || act === "relay.done") return handleRelay(env, body, allowed);
    if (act === "briefing.preview" || act === "briefing.send") return handleBriefing(env, body, allowed);
    if (act === "lectio.get" || act === "lectio.token") return handleLectio(env, body, allowed);

    if (act === "capabilities") {
      /* `vision` says whether a separate vision model is configured, which is what
         lets the UI be honest instead of hopeful: with no binding and a text-only
         chat model, screenshots are worth nothing and the app should say so rather
         than let the agent narrate a screen it cannot see. It reports the binding,
         not a claim about the default model — nobody here can know whether
         qwen3.8-max accepts an image except by asking it. */
      return json({
        sync: !!env.SYNC,
        chats: !!env.RELAY,
        notion: !!env.NOTION_TOKEN,
        health: !!env.HEALTH_KEY,
        briefing: await briefingCaps(env),
        ai: useRelay(env) ? "claude" : "qwen",
        lectio: env.SYNC ? await env.SYNC.get(LECTIO_KV).then((r) => (r ? JSON.parse(r).at : null)).catch(() => null) : null,
        claude: useRelay(env) ? await relayAgent(env).catch(() => null) : null,
        model: env.QWEN_MODEL || DEFAULTS.model,
        vision: !!(typeof env.VISION_MODEL === "string" && env.VISION_MODEL.length),
        visionModel: (typeof env.VISION_MODEL === "string" && env.VISION_MODEL) || null,
      }, 200, allowed);
    }

    if (useRelay(env) && act === "models") {
      return json({ object: "list", data: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"].map((id) => ({ id, object: "model" })) }, 200, allowed);
    }
    if (!env.QWEN_API_KEY && !useRelay(env)) return fail(500, "Worker is missing QWEN_API_KEY.", allowed);
    const base = (env.QWEN_BASE || DEFAULTS.base).replace(/\/+$/, "");

    if (act === "models") {
      let list;
      try {
        list = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${env.QWEN_API_KEY}` } });
      } catch (e) {
        return fail(502, `Could not reach the provider: ${e.message}`, allowed);
      }
      const text = await list.text();
      return new Response(text, {
        status: list.status,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors(allowed || origin) },
      });
    }

    const messages = Array.isArray(body.messages) ? body.messages : null;
    if (!messages || !messages.length) return fail(400, "messages[] is required.", allowed);
    if (messages.length > LIMITS.maxMessages) {
      return fail(413, `Too many messages (max ${LIMITS.maxMessages}).`, allowed);
    }

    let total = 0, totalImageChars = 0, totalImages = 0;
    for (const m of messages) {
      if (!m || typeof m.role !== "string") return fail(400, "Each message needs a role.", allowed);
      if (!["system", "user", "assistant", "tool"].includes(m.role)) {
        return fail(400, `Unexpected role: ${m.role}`, allowed);
      }

      /* An assistant turn whose payload is a tool call carries no prose, so its
         content is null. That used to be rejected here, which is the reason tool
         calling could not work at all: the model's own reply, fed back on the next
         round exactly as the provider returned it, failed validation. */
      const calls = m.tool_calls;
      if (calls !== undefined) {
        if (m.role !== "assistant") return fail(400, "Only an assistant message may carry tool_calls.", allowed);
        const why = validToolCalls(calls);
        if (why) return fail(400, why, allowed);
      }
      if (m.role === "tool" && (typeof m.tool_call_id !== "string" || !m.tool_call_id.length)) {
        return fail(400, "A tool result needs the tool_call_id it answers.", allowed);
      }
      if (typeof m.tool_call_id === "string" && m.tool_call_id.length > LIMITS.maxToolCallIdChars) {
        return fail(400, "A tool_call_id was too long.", allowed);
      }

      let got;
      if (m.content === null || m.content === undefined) {
        // Permitted only when the message says something a different way.
        if (!(m.role === "assistant" && calls !== undefined)) {
          return fail(400, "A message with no content must carry tool_calls.", allowed);
        }
        got = { chars: 0, imageChars: 0, images: 0 };
      } else {
        got = measure(m.content);
      }
      if (got.error) return fail(400, got.error, allowed);
      if (got.chars > LIMITS.maxCharsPerMessage) {
        return fail(413, "One message is too long — shorten it or attach less.", allowed);
      }
      total += got.chars;
      totalImageChars += got.imageChars;
      totalImages += got.images;
    }
    if (total > LIMITS.maxTotalChars) return fail(413, "Conversation too long — start a new chat.", allowed);
    if (totalImages > LIMITS.maxImages) return fail(413, `Too many images (max ${LIMITS.maxImages}).`, allowed);
    if (totalImageChars > LIMITS.maxTotalImageChars) return fail(413, "Those images are too large altogether.", allowed);

    const stream = body.stream !== false;
    if (useRelay(env)) return relayChat(env, ctx, body, messages, stream, allowed, origin);
    const asked =
      typeof body.model === "string" && body.model.length && body.model.length <= 64 ? body.model : null;

    /* Which model answers.
     *
     * `vision: true` is the frontend saying "this turn contains a screenshot and
     * the answer depends on seeing it". If a separate vision model is configured,
     * that turn goes there and the ordinary model choice is overridden, because a
     * text-only model handed an image does not fail loudly — it guesses, and a
     * computer-use agent that guesses at coordinates is worse than one that admits
     * it cannot see.
     *
     * With no VISION_MODEL binding this expression collapses to exactly what it was
     * before: the model the user picked, else the worker default. */
    const wantsVision = body.vision === true;
    const visionModel = typeof env.VISION_MODEL === "string" && env.VISION_MODEL.length
      ? env.VISION_MODEL
      : null;
    const chosen = wantsVision && visionModel ? visionModel : asked;

    const payload = {
      model: chosen || env.QWEN_MODEL || DEFAULTS.model,
      messages,
      stream,
      temperature: typeof body.temperature === "number" ? Math.max(0, Math.min(2, body.temperature)) : 0.6,
      max_tokens: Math.min(
        LIMITS.maxTokensOut,
        typeof body.max_tokens === "number" ? body.max_tokens : LIMITS.maxTokensOut
      ),
    };

    /* Forwarded only when asked for, so a request that does not mention tools
       produces byte-identical upstream JSON to the one it produced before this
       feature existed. That is what lets the fenced-block protocol keep working
       untouched on a provider that has no function calling. */
    if (body.tools !== undefined) {
      const why = validTools(body.tools);
      if (why) return fail(400, why, allowed);
      payload.tools = body.tools;
    }
    if (body.tool_choice !== undefined) {
      if (payload.tools === undefined) {
        return fail(400, "tool_choice was sent without any tools.", allowed);
      }
      const why = validToolChoice(body.tool_choice);
      if (why) return fail(400, why, allowed);
      payload.tool_choice = body.tool_choice;
    }

    if (stream) payload.stream_options = { include_usage: true };

    let upstream;
    try {
      upstream = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.QWEN_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      return fail(502, `Could not reach the model provider: ${e.message}`, allowed);
    }

    if (!upstream.ok) {
      const text = await upstream.text().catch(() => "");
      return fail(upstream.status, `Provider returned ${upstream.status}. ${text.slice(0, 300)}`, allowed);
    }

    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": stream ? "text/event-stream; charset=utf-8" : "application/json; charset=utf-8",
        "Cache-Control": "no-cache, no-store",
        Connection: "keep-alive",
        ...cors(allowed || origin),
      },
    });
  },
};
