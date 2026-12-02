// netlify/edge-functions/programming-share.js
//
// A coach's own programming link, /tgc/programming/?coach=barney (and TCC),
// shows their own card when it is shared on WhatsApp, iMessage or Facebook
// (Nathan, 2 Dec 2026). Link-preview robots read the page's <head> without
// running it, so for them the page's own title and picture are swapped for
// the coach's: "One-to-one programming with Barney Linssen" and the card
// drawn by programming-card.js.
//
// Everyone else, and any address without a coach that we know, gets the
// page untouched.

const SITE = "https://birdboxcoaching.com";
const APPLY = "https://app.birdboxcoaching.com/.netlify/functions/apply";
const ROBOTS = /bot\b|facebookexternalhit|facebot|whatsapp|telegram|slack|discord|linkedin|embedly|pinterest|skype|vkshare|redditbot|applebot|googlebot|bingbot|iframely|preview|twitterbot/i;
const NAME = { tgc: "The Gymnastics Course", tcc: "The Coaches Course" };

export default async (request, context) => {
  const ua = request.headers.get("user-agent") || "";
  if (!ROBOTS.test(ua)) return context.next();

  const url = new URL(request.url);
  const brand = url.pathname.split("/").filter(Boolean)[0];
  const code = (url.searchParams.get("coach") || "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 40);
  if (!code || !NAME[brand]) return context.next();

  let coach = null;
  try {
    const r = await fetch(`${APPLY}?coach=${code}`);
    coach = r.ok ? (await r.json()).coach : null;
  } catch (err) {
    console.error("programming-share lookup failed", code, err && err.message);
  }
  const res = await context.next();
  if (!coach || !(res.headers.get("content-type") || "").includes("text/html")) return res;

  const title = `One-to-one programming with ${coach.name} | ${NAME[brand]}`;
  const description = `Your training, written for you by ${coach.name.split(" ")[0]}, with video feedback in the app. Apply and your coach will be in touch within two working days.`;
  // the card as an ~80 KB JPEG (WhatsApp leaves out a preview picture much
  // over 300 KB), at a plain .jpg address (netlify.toml passes it to the image service),
  // which WhatsApp takes more readily than one with ?url=…&fm=…
  const image = `${SITE}/share/coach-link/${code}/${brand}/card.jpg`;
  const link = `${SITE}/${brand}/programming/?coach=${code}`;

  let html = await res.text();
  // take out the page's own preview tags, then add the coach's
  html = html.replace(/<meta\s+(?:property|name)="(?:og:[^"]+|twitter:[^"]+|description)"[^>]*>\s*/gi, "");
  html = html.replace(/<title>[\s\S]*?<\/title>\s*/, "");
  // right at the start of <head>: WhatsApp reads only the first part of a
  // page, and the page's styles push the end of <head> past it (2 Dec 2026)
  html = html.replace(/<head(\s[^>]*)?>/i, (open) => [open,
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="BirdBox Coaching">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${esc(link)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    `<meta property="og:image:secure_url" content="${esc(image)}">`,
    `<meta property="og:image:type" content="image/jpeg">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta name="twitter:card" content="summary_large_image">`,
  ].join("\n"));
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(html, { status: res.status, headers });
};

function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export const config = { path: ["/tgc/programming/", "/tcc/programming/", "/tgc/programming/index.html", "/tcc/programming/index.html"] };
