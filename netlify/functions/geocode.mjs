import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
// netlify/functions/geocode.mjs
//
// Turns an address into coordinates for the seminar planner.
//
//   GET /.netlify/functions/geocode?q=Calle+Mayor+1,+Madrid
//
// This sits between the browser and OpenStreetMap because their terms
// ask for an identifiable caller, and a browser cannot set a
// User-Agent. Calling it from the page directly gets refused.

const CONTACT = process.env.GEOCODE_CONTACT || "info@birdboxcoaching.com";

const __watched = async (req) => {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") || "").trim();

  // The trainer directory asks for English names, so one country is not
  // listed twice as "Spain" and "España". The planner keeps local names.
  const lang = /^[a-z]{2}$/.test(url.searchParams.get("lang") || "") ? url.searchParams.get("lang") : "";

  if (q.length < 4) {
    return json({ error: "Type a longer address." }, 400);
  }

  try {
    const target =
      "https://nominatim.openstreetmap.org/search" +
      "?format=jsonv2&limit=3&addressdetails=1&q=" + encodeURIComponent(q) +
      (lang ? "&accept-language=" + lang : "");

    const ask = () => fetch(target, {
      headers: {
        "User-Agent": `BirdBoxCoaching/1.0 (${CONTACT})`,
        "Accept": "application/json",
      },
    });

    let res = await ask();
    // OpenStreetMap allows about one lookup a second and answers 429 or
    // 629 when typing goes faster: wait a moment and ask once more
    // (30 Nov 2026, someone typing "Palma Mallorca" was refused 10 times).
    if ([429, 503, 629].includes(res.status)) {
      await new Promise((r) => setTimeout(r, 1200));
      res = await ask();
    }

    if (!res.ok) {
      return json({ error: "The map search is busy. Wait a few seconds and try again.", busy: true }, 502);
    }

    const hits = await res.json();
    if (!Array.isArray(hits) || !hits.length) {
      return json({ results: [] });
    }

    // Only what the form needs, so nothing else has to be trusted.
    const results = hits.map((h) => {
      const a = h.address || {};
      return {
        label: h.display_name || "",
        latitude: Number(h.lat),
        longitude: Number(h.lon),
        city: a.city || a.town || a.village || a.municipality ||
              a.county || "",
        country: (a.country_code || "").toUpperCase(),
        country_name: a.country || "",
      };
    });

    return json({ results });
  } catch (err) {
    console.error("geocode failed:", err);
    return json({ error: "Could not reach the lookup service." }, 502);
  }
};

// Answers are kept for a day; refusals never, or a busy moment would
// stick to that address for 24 hours.
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": status === 200 ? "public, max-age=86400" : "no-store",
    },
  });
}

export default watch("geocode", __watched);
