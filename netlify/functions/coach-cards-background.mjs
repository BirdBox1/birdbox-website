// netlify/functions/coach-cards-background.mjs
//
// Draws Trainer Directory share cards ahead of time and stores them, so
// /share/coach/<slug>.png only ever serves a file (22 Dec 2026, Nathan:
// the live drawing kept timing out and the health check kept failing).
//
// Every 15 minutes coach-cards-sweep.mjs calls it with no slug, and it
// draws any live coach whose card is missing or out of date: a new
// listing, a new photo, a changed name or gym, a course the office has
// just verified, an approval. The first run
// after this goes live draws every card (the backfill); after that a run
// usually has nothing to do.
//
// directory-me.mjs also calls it straight after a coach saves, with
// ?slug=, so their own card is ready within a minute rather than 15.
// Either call only ever draws cards that are out of date, so it is safe
// to leave open. (A scheduled function cannot be called by address, which
// is why the 15-minute timer is a separate small function.)
//
// Background function: up to 15 minutes, answers 202 at once.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { refreshCards } from "../lib/coach-card-render.mjs";

const __watched = async (req) => {
  let slug = null;
  try {
    slug = (new URL(req.url).searchParams.get("slug") || "").trim().toLowerCase() || null;
  } catch { /* no address */ }
  if (slug && !/^[a-z0-9-]{1,80}$/.test(slug)) return new Response("Bad slug", { status: 400 });

  const result = await refreshCards({ slug, deadline: Date.now() + 13 * 60 * 1000 });
  console.log("coach cards", slug || "all", JSON.stringify(result));
  return new Response(JSON.stringify(result), { status: 200, headers: { "Content-Type": "application/json" } });
};

export default watch("coach-cards-background", __watched);
