// game-tracker-read: the Game Tracker's picture reader. The web app sends one
// to six pictures of a video game's own screens (pause menu, map, save slot,
// Progress or Stats pages), usually phone photos of a TV; this asks Claude to
// read them and returns what they show as JSON. The app matches the result
// against the game's own data, so no story or mission list is sent here, and
// nothing is stored except a daily count of reads.
//
// No sign-in: the app sends only the project's publishable key, which is not
// a JWT, so this is deployed with verify_jwt off:
//   supabase functions deploy game-tracker-read --no-verify-jwt
// Protection: only the tracker's own origins (CORS), and a daily limit per
// hashed IP (25) and for everyone (300), counted by game_tracker_read_bump
// (supabase/game_tracker_reads.sql) before Claude is called.
//
// Secrets: ANTHROPIC_API_KEY (required, the same one meal-scan uses),
// GAME_READ_MODEL and GAME_READ_EFFORT (optional). SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY are injected by the runtime. Nothing here logs an
// image, an IP or what was read.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Anthropic from "npm:@anthropic-ai/sdk@1.3.0";

/// Phone photos of a TV, at an angle and with glare, need strong vision: Sonnet.
const DEFAULT_MODEL = "claude-sonnet-5-5";
const DEFAULT_EFFORT = "medium";
const EFFORTS = ["low", "medium", "high"];

const MAX_IMAGES = 6;
/// A 1568 px JPEG at 0.8 is well under this once base64-encoded.
const MAX_IMAGE_CHARS = 2_000_000;
const MAX_BODY_BYTES = 9_000_000;
const MAX_GAME = 80;

const IP_DAILY_LIMIT = 25;
const ALL_DAILY_LIMIT = 300;
/// The edge runtime cuts a request off at 150 s; answer before that.
const CLAUDE_DEADLINE_MS = 140_000;

const MAX_TITLES = 8;
const MAX_DONE = 150;
const MAX_COUNTS = 40;
const MAX_TEXT = 120;
const MAX_CHAPTER = 80;
const MAX_COUNT_VALUE = 1_000_000;

const SITE_ORIGIN = "https://doriank0810.github.io";
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

const MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
type MediaType = typeof MEDIA_TYPES[number];
type Picture = { media_type: MediaType; data: string };

const TOO_LARGE = "These pictures are too big. Try fewer at a time.";
const READ_FAILED = "Couldn't read the pictures right now. Try again, or type it in.";
const NOT_CONFIGURED = "Reading pictures isn't set up yet.";
const BAD_PICTURES = "The pictures didn't come through. Try again.";

Deno.serve(async (req: Request) => {
  const origin = allowedOrigin(req.headers.get("Origin"));
  const fail = (status: number, error: string, message: string) => json(status, { error, message }, origin);

  if (req.method === "OPTIONS") {
    if (!origin) return fail(403, "origin", "This page can't use the picture reader.");
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (!origin) return fail(403, "origin", "This page can't use the picture reader.");
  if (req.method !== "POST") return fail(405, "method", "Only POST is accepted.");

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!apiKey || !supabaseUrl || !serviceKey) {
    console.error(
      "game-tracker-read: missing",
      [
        !apiKey && "ANTHROPIC_API_KEY",
        !supabaseUrl && "SUPABASE_URL",
        !serviceKey && "SUPABASE_SERVICE_ROLE_KEY",
      ].filter(Boolean).join(", "),
    );
    return fail(500, "not_configured", NOT_CONFIGURED);
  }

  const raw = await readBody(req, MAX_BODY_BYTES);
  if (raw === null) return fail(413, "too_large", TOO_LARGE);
  const request = parseRequest(raw);
  if (!request.ok) return fail(request.status, request.error, request.message);

  // Count this read before Claude is called; over either limit, stop here.
  const ipHash = await hashIp(clientIp(req), serviceKey);
  const counts = await bumpCounts(supabaseUrl, serviceKey, ipHash);
  if (!counts.ok) return fail(counts.status, counts.error, counts.message);
  if (counts.ip > IP_DAILY_LIMIT || counts.all > ALL_DAILY_LIMIT) {
    return fail(429, "limit", "You've read enough pictures for today. Type it in instead, or try again tomorrow.");
  }

  const model = Deno.env.get("GAME_READ_MODEL") || DEFAULT_MODEL;
  const effortSetting = Deno.env.get("GAME_READ_EFFORT") || DEFAULT_EFFORT;
  const effort = EFFORTS.includes(effortSetting) ? effortSetting : DEFAULT_EFFORT;
  const params = readParams(model, effort, request.images, request.game);

  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 120_000 });
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), CLAUDE_DEADLINE_MS);
  let message: Anthropic.Message | Anthropic.Beta.BetaMessage;
  try {
    // On a policy decline the API re-runs the request on another model in the same call.
    message = supportsFallback(model)
      ? await client.beta.messages.create(
        { ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" },
        { signal: deadline.signal },
      )
      : await client.messages.create(params, { signal: deadline.signal });
  } catch (error) {
    return replyForAPIError(error, origin);
  } finally {
    clearTimeout(timer);
  }

  if (message.stop_reason !== "end_turn") {
    console.error("game-tracker-read: no usable answer", message.stop_reason);
    return fail(502, "read_failed", READ_FAILED);
  }
  let result: ReadResult;
  try {
    result = cleanResult(JSON.parse(answerText(message.content)));
  } catch {
    console.error("game-tracker-read: answer was not the expected JSON");
    return fail(502, "read_failed", READ_FAILED);
  }
  return json(200, result, origin);
});

// MARK: - What Claude is asked

const READ_PROMPT =
  `You read the screens of a video game for a player who keeps track of his progress in an app. The app matches what you read against the game's own lists, so only text that is really on the screen is useful: a guessed name is worse than none.

The pictures
- Most are phone photos of a TV: taken at an angle, with glare, reflections, moiré stripes, blur, or part of the screen cut off. Some are real screenshots.
- They show the game's pause menu, map, save or load screen, or its Progress, Stats, Checklist or Completion pages. Several pictures can show different screens of the same game: read them together and list each thing once.

How to read
- Copy text exactly as it is written on the screen: same words, spelling, capitals, numbers and punctuation, in the screen's language. Never translate, correct, shorten or reword it.
- Never guess. When a word or number is blurred, covered by glare or cut by an edge, leave that item out. Never complete a partial name, and never use what you know about the game to add, finish or correct a name.
- Ignore menu labels and buttons (Resume, Map, Settings, Back, Select), the controls legend, and anything that isn't part of the game's screen.

What to fill in
- percent: the overall story or completion percentage, as a number from 0 to 100 ("43.5%" and "43,5 %" are 43.5). It is usually labelled "Story", "Story progress", "Completion", "Game progress" or "Overall", or shown on a save slot next to the last mission's name. Not the percentage of one category, activity, collectible or area, and not a loading, download, volume or battery figure. When pictures show different overall percentages, take the one that is easiest to read. null when no overall percentage can be read.
- missionTitles: text that looks like the name of a mission, quest, job or objective: the current or last mission, the objective line on the pause menu or the map, the mission name on a save slot. Most likely first, with the current or last mission's name before objective lines. At most 8. Empty when none.
- chapter: a chapter, act or part label when one is shown ("Chapter 3", "Act II", "Part 2"), as written. null when none.
- done: the names of entries the screen marks as completed: a tick, a check mark, a filled box, "Completed", "100%", a gold medal, a crossed-out line, or a colour the screen's legend says means completed. Not entries that are only listed, locked, new, in progress or partly done. Each as written. At most 150. Empty when none.
- counts: each progress counter written as "x/y" or "x of y" on a progress or stats page, with its label as written: "Side Jobs 3/16" gives label "Side Jobs", done 3, total 16. A progress counter shown without its total ("Completed: 12") gets total null. Whole numbers only. At most 40. Empty when none.
- unreadable: true only when none of the pictures shows a game screen you can read (too blurred, glare over everything, or not a video game). Then leave every other field empty or null. Otherwise false.`;

/// Strict JSON schema for the answer. Lengths and bounds are applied in
/// cleanResult: structured outputs don't take maxItems, maxLength or maximum.
const READ_SCHEMA = {
  type: "object",
  properties: {
    unreadable: { type: "boolean" },
    percent: { type: ["number", "null"], description: "Overall story or completion %, 0 to 100" },
    chapter: { type: ["string", "null"] },
    missionTitles: { type: "array", items: { type: "string" } },
    counts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          done: { type: "integer" },
          total: { type: ["integer", "null"] },
        },
        required: ["label", "done", "total"],
        additionalProperties: false,
      },
    },
    done: { type: "array", items: { type: "string" } },
  },
  required: ["unreadable", "percent", "chapter", "missionTitles", "counts", "done"],
  additionalProperties: false,
};

function userText(count: number, game: string): string {
  const pictures = count > 1 ? `${count} pictures of one game's screens.` : "One picture of a game's screen.";
  const hint = game
    ? ` The player says the game is "${game}". That only tells you which game it is: never use it to add or complete a name.`
    : "";
  return pictures + hint;
}

/// The Messages request, minus the API key.
function readParams(model: string, effort: string, images: Picture[], game: string) {
  return {
    model,
    max_tokens: 16000,
    system: READ_PROMPT,
    messages: [
      {
        role: "user" as const,
        content: [
          ...images.flatMap((image, index) => [
            { type: "text" as const, text: `Picture ${index + 1}:` },
            {
              type: "image" as const,
              source: { type: "base64" as const, media_type: image.media_type, data: image.data },
            },
          ]),
          { type: "text" as const, text: userText(images.length, game) },
        ],
      },
    ],
    output_config: {
      effort: effort as "low" | "medium" | "high",
      format: { type: "json_schema" as const, schema: READ_SCHEMA },
    },
  };
}

/// Server-side refusal fallback exists for the 5.x Opus, Sonnet and Fable models only.
function supportsFallback(model: string): boolean {
  return /^claude-(opus|sonnet|fable)-5/.test(model);
}

/// The answer's text. After a refusal fallback, only the blocks after the last
/// switch point come from the model that answered.
function answerText(content: ReadonlyArray<{ type: string }>): string {
  let start = 0;
  content.forEach((block, index) => {
    if (block.type === "fallback") start = index + 1;
  });
  return content.slice(start)
    .map((block) => (block.type === "text" ? (block as { text?: unknown }).text : ""))
    .filter((text): text is string => typeof text === "string")
    .join("");
}

// MARK: - The answer, as the app gets it

interface ReadCount {
  label: string;
  done: number;
  total: number | null;
}

interface ReadResult {
  percent: number | null;
  missionTitles: string[];
  chapter: string | null;
  done: string[];
  counts: ReadCount[];
  unreadable: boolean;
}

/// Typed, bounded and de-duplicated. Throws when the answer isn't an object.
function cleanResult(raw: unknown): ReadResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not an object");
  const r = raw as Record<string, unknown>;
  if (r.unreadable === true) {
    return { percent: null, missionTitles: [], chapter: null, done: [], counts: [], unreadable: true };
  }
  return {
    percent: cleanPercent(r.percent),
    missionTitles: cleanList(r.missionTitles, MAX_TITLES, MAX_TEXT),
    chapter: cleanText(r.chapter, MAX_CHAPTER) || null,
    done: cleanList(r.done, MAX_DONE, MAX_TEXT),
    counts: cleanCounts(r.counts),
    unreadable: false,
  };
}

/// One line of plain text: no control or invisible characters, at most `max` characters.
function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const flat = value.replace(/\p{Cc}/gu, " ").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
  return Array.from(flat).slice(0, max).join("").trim();
}

function cleanList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (out.length >= maxItems) break;
    const text = cleanText(item, maxLength);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function cleanPercent(value: unknown): number | null {
  let n = NaN;
  if (typeof value === "number") n = value;
  else if (typeof value === "string" && value.trim()) n = Number(value.replace("%", "").replace(",", ".").trim());
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 100) / 100;
}

/// A whole number from 0 up, or null.
function cleanWhole(value: unknown): number | null {
  const n = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value.trim())
    ? Number(value)
    : NaN;
  return Number.isInteger(n) && n >= 0 && n <= MAX_COUNT_VALUE ? n : null;
}

/// Counters with a label and a whole "done"; a total that isn't a whole number,
/// or more done than the total, is a misread and is left out.
function cleanCounts(value: unknown): ReadCount[] {
  if (!Array.isArray(value)) return [];
  const out: ReadCount[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (out.length >= MAX_COUNTS) break;
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const label = cleanText(c.label, MAX_TEXT);
    const done = cleanWhole(c.done);
    const hasTotal = c.total !== null && c.total !== undefined;
    const total = hasTotal ? cleanWhole(c.total) : null;
    if (!label || done === null || (hasTotal && total === null)) continue;
    if (total !== null && done > total) continue;
    const key = `${label.toLowerCase()}|${done}|${total}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label, done, total });
  }
  return out;
}

// MARK: - The request

type Parsed =
  | { ok: true; images: Picture[]; game: string }
  | { ok: false; status: 400 | 413; error: string; message: string };

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/// `{ images: [{ media_type, data }, …], game? }`, checked picture by picture.
function parseRequest(raw: string): Parsed {
  const bad = (message: string): Parsed => ({ ok: false, status: 400, error: "bad_request", message });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return bad(BAD_PICTURES);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad(BAD_PICTURES);
  const { images, game } = body as Record<string, unknown>;
  if (!Array.isArray(images) || images.length < 1 || images.length > MAX_IMAGES) {
    return bad("Send between 1 and 6 pictures.");
  }
  const pictures: Picture[] = [];
  for (const item of images) {
    if (!item || typeof item !== "object") return bad(BAD_PICTURES);
    const { media_type, data } = item as Record<string, unknown>;
    if (typeof media_type !== "string" || !(MEDIA_TYPES as readonly string[]).includes(media_type.toLowerCase())) {
      return bad("Send the pictures as JPEG, PNG or WebP.");
    }
    if (typeof data !== "string") return bad(BAD_PICTURES);
    // Tolerate a data: URL prefix, though the app shouldn't send one.
    const base64 = data.startsWith("data:") ? data.slice(data.indexOf(",") + 1) : data;
    if (base64.length > MAX_IMAGE_CHARS) return { ok: false, status: 413, error: "too_large", message: TOO_LARGE };
    if (base64.length < 16 || base64.length % 4 !== 0 || !BASE64.test(base64)) return bad(BAD_PICTURES);
    // The bytes decide the type sent to Claude, so a mislabelled picture still reads.
    const kind = sniffType(base64);
    if (!kind) return bad("Send the pictures as JPEG, PNG or WebP.");
    pictures.push({ media_type: kind, data: base64 });
  }
  if (game !== undefined && game !== null && typeof game !== "string") return bad(BAD_PICTURES);
  return { ok: true, images: pictures, game: cleanText(game, MAX_GAME) };
}

/// The picture's real format from its first bytes, or null.
function sniffType(base64: string): MediaType | null {
  let head: string;
  try {
    head = atob(base64.slice(0, 16));
  } catch {
    return null;
  }
  if (head.charCodeAt(0) === 0xff && head.charCodeAt(1) === 0xd8 && head.charCodeAt(2) === 0xff) return "image/jpeg";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  return null;
}

/// The whole body as text, or null once it passes `max` bytes.
async function readBody(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? "0") > max) return null;
  const reader = req.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

// MARK: - Daily limit

/// The caller's IP. Cloudflare, in front of Supabase, sets cf-connecting-ip
/// itself; the first x-forwarded-for entry can be written by the caller.
function clientIp(req: Request): string {
  const cloudflare = req.headers.get("cf-connecting-ip")?.trim();
  if (cloudflare) return cloudflare;
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

/// SHA-256 of "<UTC day>|<ip>|<secret>", in hex. The raw IP is never stored.
async function hashIp(ip: string, salt: string): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${day}|${ip}|${salt}`));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type Counts =
  | { ok: true; ip: number; all: number }
  | { ok: false; status: number; error: string; message: string };

/// Adds this read to today's counts and returns them. Any failure stops the
/// read: without a count, Claude is not called.
async function bumpCounts(supabaseUrl: string, serviceKey: string, ipHash: string): Promise<Counts> {
  const failed = (status: number): Counts =>
    status === 500
      ? { ok: false, status, error: "not_configured", message: NOT_CONFIGURED }
      : { ok: false, status, error: "read_failed", message: READ_FAILED };
  // A legacy service_role key is a JWT and also goes in Authorization; a newer
  // sb_secret_ key is not a JWT and goes in apikey only.
  const headers: Record<string, string> = { apikey: serviceKey, "Content-Type": "application/json" };
  if (serviceKey.startsWith("eyJ")) headers.Authorization = `Bearer ${serviceKey}`;
  let res: Response;
  try {
    res = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/rest/v1/rpc/game_tracker_read_bump`, {
      method: "POST",
      headers,
      body: JSON.stringify({ p_ip_hash: ipHash, p_ip_limit: IP_DAILY_LIMIT }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error("game-tracker-read: count failed", error instanceof Error ? error.name : "unknown");
    return failed(502);
  }
  if (!res.ok) {
    const code = await res.json().then((body) => String(body?.code ?? "").slice(0, 20)).catch(() => "");
    console.error("game-tracker-read: count failed", res.status, code);
    // 401/403: the key is refused. 404: game_tracker_reads.sql hasn't been run.
    return failed([401, 403, 404].includes(res.status) ? 500 : 502);
  }
  const rows = await res.json().catch(() => null);
  const row = (Array.isArray(rows) ? rows[0] : rows) as { ip_count?: unknown; all_count?: unknown } | null;
  const ip = Number(row?.ip_count);
  const all = Number(row?.all_count);
  if (!Number.isFinite(ip) || !Number.isFinite(all)) {
    console.error("game-tracker-read: count answer was not two numbers");
    return failed(502);
  }
  return { ok: true, ip, all };
}

// MARK: - Replies

function allowedOrigin(origin: string | null): string | null {
  if (!origin) return null;
  return origin === SITE_ORIGIN || LOCAL_ORIGIN.test(origin) ? origin : null;
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin) return { Vary: "Origin" };
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "3600",
    Vary: "Origin",
  };
}

function json(status: number, payload: unknown, origin: string | null): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...corsHeaders(origin) },
  });
}

function replyForAPIError(error: unknown, origin: string): Response {
  const name = error instanceof Error ? error.name : "unknown";
  const status = error instanceof Anthropic.APIError ? error.status ?? "" : "";
  const detail = error instanceof Error ? error.message.slice(0, 160) : "";
  console.error("game-tracker-read: Claude call failed", name, status, detail);
  const reply = (code: number, errorCode: string, message: string) => json(code, { error: errorCode, message }, origin);
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return reply(500, "not_configured", NOT_CONFIGURED);
  }
  if (error instanceof Anthropic.BadRequestError && /image/i.test(error.message)) {
    return reply(400, "bad_request", "One of these pictures couldn't be opened. Try another one.");
  }
  return reply(502, "read_failed", READ_FAILED);
}
