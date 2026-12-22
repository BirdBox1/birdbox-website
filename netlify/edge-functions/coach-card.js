// netlify/edge-functions/coach-card.js
//
// GET /share/coach/<slug>.png -> a 1200 x 630 link-preview picture for
// one coach's page in the Trainer Directory: their photo in a BirdBox
// Trainer Directory card (BirdBox blue, square corners, name in
// capitals, their verified courses as plain tags).
//
// share-meta.js points a coach page's og:image here, so whoever shares
// their page on WhatsApp, iMessage or Facebook gets their own card.
//
// Since 22 Dec 2026 nothing is drawn here. Drawing the card on request
// kept timing out (about 26 seconds, then an error), for every coach.
// Each card is now drawn ahead of time by
// functions/coach-cards-background.mjs, when a listing changes and in a
// sweep every 15 minutes, and stored in the "directory" bucket at
// cards/<slug>-<version>.png. This only finds the current version and
// sends that file.
//
// No photo, a photo format that cannot be drawn, or a card not drawn yet
// (a listing changed in the last few minutes): the general Trainer
// Directory picture, until the card is ready.

import { cardVersion, cardFile, canDraw } from "../lib/coach-card-layout.js";

const FALLBACK = "/share/coach.jpg";

export default async (request) => {
  const url = new URL(request.url);
  // Never kept: the real card may be stored a minute from now.
  const fallback = () => new Response(null, {
    status: 302,
    headers: { Location: new URL(FALLBACK, url).toString(), "Cache-Control": "no-store" },
  });
  const m = url.pathname.match(/^\/share\/coach\/([a-z0-9-]+)\.png$/);
  if (!m) return fallback();
  const slug = m[1];

  try {
    const r = await fetch(`${url.origin}/.netlify/functions/directory-public?slug=${slug}`);
    const coach = r.ok ? (await r.json()).coach : null;
    if (!coach || !canDraw(coach)) return fallback();

    // The stored card sits beside their photo, in the same public bucket.
    const at = coach.photo.indexOf("/storage/v1/object/public/directory/");
    if (at <= 0) return fallback();
    const base = coach.photo.slice(0, at);
    const file = await fetch(`${base}/storage/v1/object/public/directory/${cardFile(slug, cardVersion(coach))}`);
    if (!file.ok) return fallback();

    const headers = new Headers({ "Content-Type": "image/png" });
    headers.set("Cache-Control", "public, max-age=3600");
    // Netlify keeps it a day; a coach's save clears every "directory"
    // copy (directory-me.mjs), so a changed card shows straight away.
    headers.set("Netlify-CDN-Cache-Control", "public, durable, max-age=86400, stale-while-revalidate=604800");
    headers.set("Netlify-Cache-Tag", "directory");
    return new Response(file.body, { status: 200, headers });
  } catch (err) {
    console.error("coach-card failed", slug, err && err.message);
    return fallback();
  }
};

export const config = { path: "/share/coach/*", cache: "manual" };
