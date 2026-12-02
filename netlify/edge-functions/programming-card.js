// netlify/edge-functions/programming-card.js
//
// GET /share/programming/<code>-<tgc|tcc>.png -> a 1200 x 630 link-preview
// picture for one coach's own programming link (Nathan, 2 Dec 2026): the
// course photo and logo, "One-to-one programming", the coach's name and
// their Meet the Team photo marked "Your coach".
//
// programming-share.js points the og:image of /tgc/programming/?coach=<code>
// (and TCC) here, so a coach who shares their link on WhatsApp gets their
// own card. It is drawn on request and cached; a coach with no photo, or a
// photo the drawing library cannot read, gets the course's usual picture.

import { ImageResponse } from "https://deno.land/x/og_edge@0.0.6/mod.ts";
import { encodeBase64 } from "https://deno.land/std@0.224.0/encoding/base64.ts";

const APPLY = "https://app.birdboxcoaching.com/.netlify/functions/apply";
const COURSE = {
  tgc: { bar: "#D8393D", tagText: "#FFFFFF", photo: "/tgc/ng6346.jpeg", logo: "/gift/card/logos/tgc.png", logoW: 104, logoH: 86 },
  tcc: { bar: "#4FA8DE", tagText: "#14100F", photo: "/tcc/ng6953.jpeg", logo: "/gift/card/logos/tcc.png", logoW: 160, logoH: 82 },
};

export default async (request) => {
  const url = new URL(request.url);
  const m = url.pathname.match(/^\/share\/programming\/([a-z]+)-(tgc|tcc)\.png$/);
  const brand = m ? m[2] : "tgc";
  const fallback = Response.redirect(new URL(`/share/${brand}-programming.jpg`, url), 302);
  if (!m) return fallback;
  const code = m[1];
  const c = COURSE[brand];

  try {
    const r = await fetch(`${APPLY}?coach=${code}`);
    const coach = r.ok ? (await r.json()).coach : null;
    if (!coach || !coach.photo) return fallback;

    const [photo, bg, logo] = await Promise.all([
      dataUri(coach.photo), dataUri(`${url.origin}${c.photo}`), dataUri(`${url.origin}${c.logo}`),
    ]);
    if (!photo || !bg || !logo) return fallback;

    const fonts = await Promise.all([
      ["latin", 400], ["latin", 800], ["latin-ext", 400], ["latin-ext", 800],
    ].map(async ([set, weight]) => {
      const f = await fetch(`${url.origin}/share/fonts/inter-${set}-${weight}.woff`);
      if (!f.ok) throw new Error(`font inter-${set}-${weight} ${f.status}`);
      return { name: "Inter", weight, style: "normal", data: await f.arrayBuffer() };
    }));

    const img = new ImageResponse(card({ name: coach.name || "Your coach", photo, bg, logo, c }),
      { width: 1200, height: 630, fonts });
    // drawn here, inside the try, so a drawing failure still falls back
    const png = await img.arrayBuffer();
    const headers = new Headers({ "Content-Type": "image/png" });
    headers.set("Cache-Control", "public, max-age=86400");
    headers.set("Netlify-CDN-Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
    return new Response(png, { status: 200, headers });
  } catch (err) {
    console.error("programming-card failed", code, brand, err && err.message);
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

// The layout Nathan approved on 2 Dec 2026 (sample in docs/email-previews).
function card({ name, photo, bg, logo, c }) {
  const h = (type, style, children, extra) => ({ type, props: { style, children, ...(extra || {}) } });
  return h("div", { width: 1200, height: 630, display: "flex", position: "relative", background: "#14100F", fontFamily: "Inter" }, [
    h("img", { position: "absolute", left: 0, top: 0, width: 1200, height: 630, objectFit: "cover" }, undefined, { src: bg, width: 1200, height: 630 }),
    h("div", { position: "absolute", left: 0, top: 0, width: 1200, height: 630, display: "flex",
      backgroundImage: "linear-gradient(90deg, rgba(14,11,10,0.96) 0%, rgba(14,11,10,0.9) 45%, rgba(14,11,10,0.55) 100%)" }),
    h("div", { position: "absolute", left: 0, top: 0, width: 12, height: 630, background: c.bar }),
    h("div", { position: "absolute", left: 76, top: 60, width: 600, height: 514, display: "flex", flexDirection: "column", justifyContent: "space-between", color: "#FFFFFF" }, [
      h("img", { width: c.logoW, height: c.logoH }, undefined, { src: logo, width: c.logoW, height: c.logoH }),
      h("div", { display: "flex", flexDirection: "column" }, [
        h("div", { fontSize: 22, letterSpacing: 4, fontWeight: 800 }, "ONE-TO-ONE PROGRAMMING"),
        h("div", { fontSize: name.length > 18 ? 58 : 72, fontWeight: 800, lineHeight: 1.02, letterSpacing: -1, marginTop: 14 }, name),
        h("div", { fontSize: 27, lineHeight: 1.35, marginTop: 18, fontWeight: 400 }, "Your training, written for you by your coach, with video feedback in the app."),
      ]),
      h("div", { fontSize: 22, fontWeight: 800 }, "Apply at birdboxcoaching.com"),
    ]),
    h("img", { position: "absolute", left: 722, top: 105, width: 400, height: 420, objectFit: "cover", border: "6px solid #FFFFFF" }, undefined, { src: photo, width: 400, height: 420 }),
    h("div", { position: "absolute", left: 722, top: 497, width: 400, height: 54, display: "flex", alignItems: "center", justifyContent: "center",
      background: c.bar, color: c.tagText, fontSize: 20, fontWeight: 800, letterSpacing: 3 }, "YOUR COACH"),
  ]);
}

export const config = { path: "/share/programming/*", cache: "manual" };
