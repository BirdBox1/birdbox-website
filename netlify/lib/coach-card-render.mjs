// netlify/lib/coach-card-render.mjs
//
// Draws Trainer Directory share cards in Node and stores them, so sharing
// a coach's page never has to draw anything (see coach-card-layout.js for
// why). Used by functions/coach-cards-background.mjs.
//
// A card is stored at directory/cards/<slug>-<version>.png. The version
// changes with anything drawn on it, so "is this coach's card up to date"
// is just "is that file there". Older versions of a coach's card are
// removed once the new one is stored.

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import satori from "satori";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { db, readAll, PROFILE_FIELDS, qualificationsFor, statusOf, publicProfile } from "./directory.mjs";
import { card, cardInputs, cardVersion, cardFile, canDraw } from "./coach-card-layout.js";

const BUCKET = "directory";
const require = createRequire(import.meta.url);

let ready = null;
function setUp() {
  ready ??= (async () => {
    let wasm;
    try { wasm = await readFile(require.resolve("@resvg/resvg-wasm/index_bg.wasm")); }
    catch { wasm = await readFile("node_modules/@resvg/resvg-wasm/index_bg.wasm"); }
    await initWasm(wasm);
    const fonts = await Promise.all([
      ["latin", 400], ["latin", 800], ["latin-ext", 400], ["latin-ext", 800],
    ].map(async ([set, weight]) => ({
      // The two halves of Inter under different names: with one name
      // only the first half was used and letters such as "ł" (Oława)
      // came out as boxes. Satori looks in the other fonts for a letter
      // the first one lacks.
      name: set === "latin" ? "Inter" : "Inter Ext", weight, style: "normal",
      data: await readFile(`share/fonts/inter-${set}-${weight}.woff`),
    })));
    const bird = "data:image/png;base64," + (await readFile("brand/birdBox-silver.png")).toString("base64");
    return { fonts, bird };
  })();
  return ready;
}

// Only JPEG and PNG can be drawn; anything else gives null.
async function photoData(src) {
  const r = await fetch(src);
  if (!r.ok) return null;
  const type = (r.headers.get("content-type") || "").split(";")[0].trim();
  if (!/^image\/(jpeg|jpg|png)$/.test(type)) return null;
  return `data:${type};base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}`;
}

// One coach (as directory-public returns them) -> PNG bytes, or null when
// their photo cannot be drawn.
export async function drawCard(coach) {
  const { fonts, bird } = await setUp();
  const photo = await photoData(coach.photo);
  if (!photo) return null;
  const svg = await satori(card({ ...cardInputs(coach), photo, bird }), { width: 1200, height: 630, fonts });
  return new Resvg(svg, { fitTo: { mode: "width", value: 1200 } }).render().asPng();
}

// Every coach live in the directory, as the public sees them.
export async function liveCoaches(slug) {
  const profiles = await readAll(() => {
    let q = db.from("directory_profiles").select(PROFILE_FIELDS)
      .eq("visible", true).is("hidden_at", null).order("id");
    if (slug) q = q.eq("slug", slug);
    return q;
  });
  const quals = await qualificationsFor(profiles);
  return profiles.filter((p) => statusOf(p, quals.get(p.id)) === "live")
    .map((p) => publicProfile(p, quals.get(p.id)));
}

// Every stored card file name, e.g. "jane-doe-1x2y3z.png".
async function storedCards() {
  const names = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await db.storage.from(BUCKET).list("cards", { limit: 1000, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw new Error("Could not list the stored cards: " + error.message);
    names.push(...(data || []).map((f) => f.name));
    if (!data || data.length < 1000) return names;
  }
}

// Draws the card of every live coach whose current card is not stored yet,
// and removes their older ones. Stops early at the deadline (ms since the
// epoch) so a run always finishes cleanly; the next run carries on.
export async function refreshCards({ slug = null, deadline = Date.now() + 13 * 60 * 1000 } = {}) {
  const coaches = (await liveCoaches(slug)).filter(canDraw);
  const have = new Set(await storedCards());
  const result = { checked: coaches.length, drawn: 0, skipped: 0, failed: [], removed: 0, unfinished: 0 };

  for (const coach of coaches) {
    const want = cardFile(coach.slug, cardVersion(coach));
    const name = want.slice("cards/".length);
    if (have.has(name)) continue;
    if (Date.now() > deadline) { result.unfinished++; continue; }
    try {
      const png = await drawCard(coach);
      if (!png) { result.skipped++; continue; }
      const { error } = await db.storage.from(BUCKET).upload(want, png, {
        contentType: "image/png", upsert: true, cacheControl: "31536000",
      });
      if (error) throw new Error(error.message);
      result.drawn++;
      // The coach's older cards: same slug, then "-<version>.png".
      const old = [...have].filter((n) => n !== name && n.startsWith(coach.slug + "-") &&
        /^[a-z0-9]+\.png$/.test(n.slice(coach.slug.length + 1)));
      if (old.length) {
        const { error: rmErr } = await db.storage.from(BUCKET).remove(old.map((n) => "cards/" + n));
        if (!rmErr) result.removed += old.length;
      }
    } catch (err) {
      console.error("coach card failed", coach.slug, err && err.message);
      result.failed.push(coach.slug);
    }
  }
  return result;
}
