// netlify/functions/coach-cards-sweep.mjs
//
// Every 15 minutes: asks coach-cards-background.mjs to draw any Trainer
// Directory share card that is missing or out of date. The drawing itself
// happens there (a background function has 15 minutes; this one has 30
// seconds and only starts it).

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs

const SITE = (process.env.URL || "https://birdboxcoaching.com").replace(/\/+$/, "");

const __watched = async () => {
  const r = await fetch(`${SITE}/.netlify/functions/coach-cards-background`, { method: "POST" });
  return new Response(`started: ${r.status}`, { status: r.ok ? 200 : 502 });
};

export default watch("coach-cards-sweep", __watched);

export const config = { schedule: "*/15 * * * *" };
