// netlify/edge-functions/mentorship-share.js
//
// A mentor's own BirdBox Mentorship link, /mentorship/apply/?coach=nathan,
// shows their own card when it is shared on WhatsApp, iMessage or Facebook
// (Nathan, 3 Dec 2026), like the programming coach links
// (programming-share.js). Link-preview robots read the page's <head> without
// running it, so for them the page's title and picture are swapped for the
// mentor's: "BirdBox Mentorship with Nathan Bird" and the card drawn by
// mentorship-card.js. The page itself picks the mentor for the person.
//
// For everyone, the mentor is also written into the page ("You are applying
// to work with Nathan Bird…"), so it shows and is chosen without waiting for
// the page's script (3 Dec 2026). Any address without a mentor code we know
// gets the page untouched.

import { MENTOR_TEAM } from "../../portal/mentor/mentor-team.js";

const SITE = "https://birdboxcoaching.com";
const ROBOTS = /bot\b|facebookexternalhit|facebot|whatsapp|telegram|slack|discord|linkedin|embedly|pinterest|skype|vkshare|redditbot|applebot|googlebot|bingbot|iframely|preview|twitterbot/i;

export default async (request, context) => {
  const ua = request.headers.get("user-agent") || "";
  const url = new URL(request.url);
  const code = (url.searchParams.get("coach") || "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 40);
  const mentor = code && MENTOR_TEAM.find((m) => m.code === code);
  if (!mentor) return context.next();

  const res = await context.next();
  if (!(res.headers.get("content-type") || "").includes("text/html")) return res;

  const first = mentor.name.split(" ")[0];
  const title = `BirdBox Mentorship with ${mentor.name}`;
  const description = `One-to-one mentorship for coaches with ${first}, starting 4 January 2027. Pre-register now: nothing to pay until your discovery call is booked.`;
  // the card as a small JPEG at a plain .jpg address (netlify.toml), which
  // WhatsApp takes more readily than one with ?url=…&fm=…
  const image = `${SITE}/share/mentor-link/${code}/card.jpg`;
  const link = `${SITE}/mentorship/apply/?coach=${code}`;

  let html = await res.text();
  html = html.replace(/<div class="withmentor hidden" id="linked" data-id="">[\s\S]*?<\/div>/, () =>
    `<div class="withmentor" id="linked" data-id="${esc(mentor.id)}"><img id="lkimg" alt="" width="72" height="72" src="/birdbox-team/${esc(mentor.photo)}.jpeg">` +
    `<p>You are applying to work with <b id="lkname">${esc(mentor.name)}</b>, who will be your mentor.</p></div>`);
  if (!ROBOTS.test(ua)) return send(html, res);

  // take out the page's own preview tags, then add the mentor's
  html = html.replace(/<meta\s+(?:property|name)="(?:og:[^"]+|twitter:[^"]+|description)"[^>]*>\s*/gi, "");
  html = html.replace(/<title>[\s\S]*?<\/title>\s*/, "");
  // right at the start of <head>: WhatsApp reads only the first part of a page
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
  return send(html, res);
};

function send(html, res) {
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(html, { status: res.status, headers });
}

function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export const config = { path: ["/mentorship/apply/", "/mentorship/apply/index.html"] };
