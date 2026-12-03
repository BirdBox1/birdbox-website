// netlify/edge-functions/mentorship-card.js
//
// GET /share/mentorship/<code>.png -> a 1200 x 630 link-preview picture for
// one mentor's own BirdBox Mentorship link (Nathan, 3 Dec 2026), the same
// business card as the programming coach links (programming-card.js) in
// BirdBox blue: "BirdBox Mentorship", the mentor's name and their Meet the
// Team photo marked "Your coach".
//
// mentorship-share.js points the og:image of /mentorship/apply/?coach=<code>
// here. Only mentors with a code in portal/mentor/mentor-team.js have a card;
// anything else, or a drawing failure, gets the BirdBox team picture.

import { ImageResponse } from "https://deno.land/x/og_edge@0.0.6/mod.ts";
import { encodeBase64 } from "https://deno.land/std@0.224.0/encoding/base64.ts";
import { MENTOR_TEAM } from "../../portal/mentor/mentor-team.js";

const BLUE = "#2f7fd0";
const BG = "/brand/team-2026.jpeg";
const LOGO = { src: "/brand/birdbox-mark.png", w: 92, h: 102 };

export default async (request) => {
  const url = new URL(request.url);
  const fallback = Response.redirect(new URL("/share/team.jpg", url), 302);
  const m = url.pathname.match(/^\/share\/mentorship\/([a-z]+)\.png$/);
  const mentor = m && MENTOR_TEAM.find((x) => x.code === m[1]);
  if (!mentor) return fallback;

  try {
    const [photo, bg, logo] = await Promise.all([
      dataUri(`${url.origin}/birdbox-team/${mentor.photo}.jpeg`), dataUri(`${url.origin}${BG}`), dataUri(`${url.origin}${LOGO.src}`),
    ]);
    if (!photo || !bg || !logo) return fallback;

    const fonts = await Promise.all([
      ["latin", 400], ["latin", 800], ["latin-ext", 400], ["latin-ext", 800],
    ].map(async ([set, weight]) => {
      const f = await fetch(`${url.origin}/share/fonts/inter-${set}-${weight}.woff`);
      if (!f.ok) throw new Error(`font inter-${set}-${weight} ${f.status}`);
      return { name: "Inter", weight, style: "normal", data: await f.arrayBuffer() };
    }));

    const img = new ImageResponse(card({ name: mentor.name, photo, bg, logo }), { width: 1200, height: 630, fonts });
    // drawn here, inside the try, so a drawing failure still falls back
    const png = await img.arrayBuffer();
    const headers = new Headers({ "Content-Type": "image/png" });
    headers.set("Cache-Control", "public, max-age=86400");
    headers.set("Netlify-CDN-Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
    return new Response(png, { status: 200, headers });
  } catch (err) {
    console.error("mentorship-card failed", m && m[1], err && err.message);
    return fallback;
  }
};

// Only JPEG and PNG: the drawing library cannot read WebP or HEIC.
async function dataUri(src) {
  const r = await fetch(src);
  if (!r.ok) return null;
  const type = (r.headers.get("content-type") || "").split(";")[0].trim();
  if (!/^image\/(jpeg|jpg|png)$/.test(type)) return null;
  return `data:${type};base64,${encodeBase64(new Uint8Array(await r.arrayBuffer()))}`;
}

// The programming card's layout (approved 2 Dec 2026), BirdBox blue.
function card({ name, photo, bg, logo }) {
  const h = (type, style, children, extra) => ({ type, props: { style, children, ...(extra || {}) } });
  return h("div", { width: 1200, height: 630, display: "flex", position: "relative", background: "#14100F", fontFamily: "Inter" }, [
    h("img", { position: "absolute", left: 0, top: 0, width: 1200, height: 630, objectFit: "cover" }, undefined, { src: bg, width: 1200, height: 630 }),
    h("div", { position: "absolute", left: 0, top: 0, width: 1200, height: 630, display: "flex",
      backgroundImage: "linear-gradient(90deg, rgba(14,11,10,0.96) 0%, rgba(14,11,10,0.9) 45%, rgba(14,11,10,0.6) 100%)" }),
    h("div", { position: "absolute", left: 0, top: 0, width: 12, height: 630, background: BLUE }),
    h("div", { position: "absolute", left: 76, top: 60, width: 600, height: 514, display: "flex", flexDirection: "column", justifyContent: "space-between", color: "#FFFFFF" }, [
      h("img", { width: LOGO.w, height: LOGO.h }, undefined, { src: logo, width: LOGO.w, height: LOGO.h }),
      h("div", { display: "flex", flexDirection: "column" }, [
        h("div", { fontSize: 22, letterSpacing: 4, fontWeight: 800 }, "BIRDBOX MENTORSHIP"),
        h("div", { fontSize: name.length > 18 ? 58 : 72, fontWeight: 800, lineHeight: 1.02, letterSpacing: -1, marginTop: 14 }, name),
        h("div", { fontSize: 27, lineHeight: 1.35, marginTop: 18, fontWeight: 400 }, "One-to-one mentorship for coaches, with your own mentor every week."),
      ]),
      h("div", { fontSize: 22, fontWeight: 800 }, "Apply at birdboxcoaching.com"),
    ]),
    h("img", { position: "absolute", left: 722, top: 105, width: 400, height: 420, objectFit: "cover", border: "6px solid #FFFFFF" }, undefined, { src: photo, width: 400, height: 420 }),
    h("div", { position: "absolute", left: 722, top: 497, width: 400, height: 54, display: "flex", alignItems: "center", justifyContent: "center",
      background: BLUE, color: "#FFFFFF", fontSize: 20, fontWeight: 800, letterSpacing: 3 }, "YOUR COACH"),
  ]);
}

export const config = { path: "/share/mentorship/*", cache: "manual" };
