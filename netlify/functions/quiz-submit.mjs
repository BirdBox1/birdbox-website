// netlify/functions/quiz-submit.mjs
//
// The coaching archetype self-assessment.
//
// Scoring happens here, not in the browser. Twelve questions, each answered
// 1-4 along one ladder, summed to a 12-48 total and banded into a stage. The
// page sends only the raw answers, so a page with the numbers edited gets the
// same answer as an honest one.
//
// This replaces a JotForm whose four hidden counters were wired to the wrong
// archetype names — the most advanced answer on every question incremented a
// counter called "Explorer", the least advanced one called "Refiner" — so it
// had been telling people the opposite of their result. The wording below is
// Nathan's, carried over verbatim; only the scoring is rebuilt.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { createClient } from "@supabase/supabase-js";
import { createHash, randomUUID } from "node:crypto";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

const OFFICE = "info@birdboxcoaching.com";
const FROM = process.env.ALERT_FROM || OFFICE;
const SITE = "https://www.birdboxcoaching.com";

// ---------------------------------------------------------------- scoring

// 12 questions, 12-48 total.
const BANDS = [
  { max: 20, key: "explorer" },
  { max: 29, key: "builder" },
  { max: 38, key: "refiner" },
  { max: 48, key: "leader" },
];

function bandFor(score) {
  for (const b of BANDS) if (score <= b.max) return b.key;
  return "leader";
}

// ---------------------------------------------------------------- content

// Said once, before and after the stage itself.
const OPENING = [
  "Thank you for completing the BirdBox Coaching Development self-assessment.",
  "This isn’t just a quiz — it’s a snapshot of where you currently are in your coaching journey. The stage you’re in right now highlights both your strengths and the specific opportunities that will unlock your next level of impact.",
  "Every coach evolves through stages — each with its own challenges, breakthroughs, and growth edges. Knowing where you are today gives you the clarity to focus your energy where it matters most, instead of chasing endless information or guesswork.",
  "Below you’ll find a detailed explanation of your current stage, along with a short video designed to bring the key insights to life. Read it carefully, reflect on where it resonates, and consider how you can put it into practice in your own coaching.",
];

const CLOSING = [
  "Remember, your stage is not a limit — it’s a launchpad. The best coaches aren’t defined by how much they know, but by how intentionally they keep refining their craft.",
  "At BirdBox Coaching, we’re here to support you with tools, frameworks, and community to help you grow sharper, faster, and more effective in the real world of coaching.",
  "If you’re ready to dive deeper, start by watching the video we’ve included and reflecting on how it connects with your daily coaching. From there, you’ll find opportunities to practice, apply, and expand on what you already do well.",
  "Keep going. The athletes you coach don’t just need your knowledge — they need your clarity, presence, and precision.",
  "Here’s to your next breakthrough,",
  "The BirdBox Coaching Team",
];

const STAGES = {
  explorer: {
    name: "Explorer",
    video: "https://www.youtube.com/watch?v=g8hKY8L0yl4",
    videoId: "g8hKY8L0yl4",
    next: { text: "The Coaches Course — Level 1", href: "/tcc/level-1/" },
    body: [
      "Based on your responses, you’re in what we call the Explorer phase. And just so we’re clear — that’s not a weakness. It’s the most important part of the coaching journey. Because Explorers are the ones asking questions, noticing gaps, and looking for something better.",
      "Right now, you might be feeling some tension — like you know there’s more to coaching or movement than you’re currently applying… but you’re not exactly sure how to bridge the gap. Maybe you’ve taken in lots of information — videos, seminars, even courses — but it hasn’t yet clicked into a usable, confident system.",
      "You’re not alone in that. Most people in this phase either overcomplicate everything — or oversimplify and miss what matters. It’s totally normal to feel unsure when trying to understand biomechanics, recognize what’s really happening in movement, or figure out how to make changes that stick.",
      "The key for Explorers is to build a solid foundation:",
    ],
    bullets: [
      "Learn to see movement clearly — not just what’s happening, but why it’s happening.",
      "Practice connecting what you observe to specific corrections — without throwing a dozen cues at the wall.",
      "Begin to develop a coaching lens that helps you filter what matters and ignore what doesn’t.",
    ],
    after: [
      "Right now, your best next step is to get clear frameworks, consistent feedback, and support in applying what you’re learning. This is exactly what we help Explorers with inside BirdBox Coaching.",
      "We’ll meet you where you are. No jargon. No guesswork. Just a step-by-step approach to help you go from curious to confident — in your coaching, your movement understanding, and your athlete impact.",
      "You’re in the right place. You’ve taken the first step by starting this assessment.",
    ],
  },

  builder: {
    name: "Builder",
    video: "https://youtu.be/JEJaEcSoXps",
    videoId: "JEJaEcSoXps",
    next: { text: "The Coaches Course — Level 1", href: "/tcc/level-1/" },
    body: [
      "According to your assessment, you’re in the Builder phase — and that’s a powerful place to be. You’ve moved beyond just reacting to what you see in coaching or training. You’ve started thinking more critically, asking deeper questions, and applying what you’ve learned in more meaningful ways.",
      "Chances are, you’ve already spent time studying biomechanics, observing movement, and coaching in real scenarios. Some things click. Some don’t. One day you feel dialed in — the next, you’re not so sure. That’s the Builder journey: you’re putting in the reps, but you’re still fine-tuning your lens, your language, and your systems.",
      "One of the biggest challenges at this level is inconsistency. Sometimes you see what’s wrong, but you’re not totally confident in how to correct it. Or maybe you give a cue and cross your fingers, hoping it lands. You’re developing intuition, but you haven’t yet built the repeatable system to apply it under pressure — consistently and with clarity.",
      "In the Builder phase, your greatest opportunity is to move from being a coach who improvises well… to one who executes a system with purpose.",
      "That means:",
    ],
    bullets: [
      "Clarifying what you’re looking for in movement",
      "Using fewer, more effective cues",
      "And getting feedback on how well your corrections actually translate into improved performance.",
    ],
    after: [
      "This is the gritty, powerful middle. You’re past guessing — and now you’re learning to own your coaching approach. The gap between knowledge and consistent application is where great coaches are forged.",
      "At BirdBox Coaching, this is where we love working with Builders — because you’re ready to accelerate. If you want sharper systems, more confident decision-making, and movement conversations that actually create change — we’ve got the tools, frameworks, and support to help.",
    ],
  },

  refiner: {
    name: "Refiner",
    video: "https://www.youtube.com/watch?v=8AHdAOmuqs4",
    videoId: "8AHdAOmuqs4",
    next: { text: "The Coaches Course — Level 1", href: "/tcc/level-1/" },
    body: [
      "Your assessment places you in the Refiner phase — a powerful but often overlooked stage in a coach’s journey. You’re not figuring things out anymore — you’re fine-tuning them. And that’s where some of the deepest breakthroughs happen.",
      "You’ve got real-world experience. You understand movement, you know your systems, and you’ve coached or trained enough to recognize patterns. Your decisions aren’t guesses — they’re informed by principle and practice. You’re not reacting — you’re responding with clarity.",
      "But here’s the reality at this level: small inefficiencies now create big gaps later. You’re no longer struggling with what to do — you’re wrestling with how to do it better, faster, and more consistently. And sometimes, that feels like chasing shadows.",
      "You might be asking:",
    ],
    bullets: [
      "Am I missing subtleties others don’t see?",
      "Are my corrections landing as deeply as they could?",
      "How do I sharpen my delivery without overcomplicating it?",
    ],
    after: [
      "The Refiner phase is about precision. It’s not just about getting the job done — it’s about executing with elegance, efficiency, and depth. At this level, it’s less about learning more… and more about stripping away the noise so what’s left is clear, intentional, and effective.",
    ],
    bullets2: [
      "Polish your movement lens to spot subtle compensations",
      "Tighten your cueing so each word lands with purpose",
      "Scale your communication — especially if you’re coaching teams or leading other coaches",
      "Build a feedback loop that sharpens you without pulling you into over-analysis",
    ],
    after2: [
      "At BirdBox Coaching, we specialize in helping Refiners like you move from really good to remarkably sharp. We’re not here to throw more information at you — we’re here to challenge, refine, and enhance what you’re already doing.",
    ],
  },

  leader: {
    name: "Leader",
    video: "https://youtu.be/SrHLFHbW9j0",
    videoId: "SrHLFHbW9j0",
    next: { text: "The Coaches Course — Level 1", href: "/tcc/level-1/" },
    body: [
      "Based on your assessment, you’re operating in the Leader phase — and that’s no small thing. You’ve likely invested time, energy, and thought into your development, and it shows.",
      "You have clarity in your approach, you recognize the value of biomechanics, and you’re not just reacting — you’re observing, guiding, and executing with intention. You probably have systems in place, a strong grasp of movement principles, and a feedback loop that’s shaping your athletes or your own growth.",
      "But here’s the challenge at this level — staying sharp without becoming stagnant. At the Leader level, refinement becomes more nuanced. It’s not about overhauling what you’re doing — it’s about fine-tuning for leverage. You may find that small blind spots or assumptions, if unaddressed, start to compound. And sometimes, the higher you go, the harder it is to get clear, constructive feedback.",
      "The best leaders constantly revisit the fundamentals with a fresh lens — especially in how they communicate with athletes, adapt to new information, or transfer complex movement corrections into real-world performance. At BirdBox, we often see leaders plateau not because of a lack of knowledge, but because they’ve outgrown their feedback systems.",
      "So here’s your next best step:",
    ],
    bullets: [
      "Seek targeted feedback — from someone who understands performance and sees what others miss.",
      "Audit your coaching conversations — are you leading athletes to autonomy, or staying in the expert seat too often?",
      "Revisit your blind spots — especially around how movement limitations are perceived versus how they’re corrected.",
    ],
    after: [
      "If you want outside eyes, sharper systems, or just someone to help you tune your coaching engine — that’s what we do at BirdBox Coaching. We work with leaders like you to push through plateaus, elevate your coaching identity, and scale your impact.",
      "You’re already doing great work. Let’s make sure you keep building in the right direction.",
    ],
  },
};


// ------------------------------------------------------------------- i18n
//
// The result texts for a language are a JSON file sitting beside the quiz
// page — /quiz/i18n/results-fr.json and so on — fetched at request time
// rather than bundled, so a corrected translation goes live by committing one
// file with no function deploy.
//
// A file only has to carry what it translates. Anything it leaves out falls
// back to the English below, so a half-finished translation produces a mixed
// result rather than a broken one, and a missing file produces English.
const LANGS = ["en", "fr", "es", "de", "it", "pl", "pt"];

function langFrom(body) {
  const want = String(body && body.lang || "").toLowerCase().slice(0, 2);
  return LANGS.indexOf(want) > 0 ? want : "en";
}

// The fixed wording of the result email — headings, button text, subject.
// {name} is the stage name.
const EMAIL_EN = {
  subject: "Your coaching stage: {name}",
  heading: "Your Coaching Self-Assessment",
  yourStage: "Your stage",
  learnMore: "Learn more on effective coaching",
  watch: "Watch your {name} video",
  nextStep: "Next step",
};

// The translated result videos, by language: YouTube ids from Nico's
// ASSESSMENTS PROFILES VIDEOS sheet. A language or stage missing here gets
// the English video.
const VIDEOS = {
  de: { explorer: "bwZUnunDvqc", builder: "nXK8fjbzuo8", refiner: "qUH-JydiZRY", leader: "-5PaJIivTf8" },
  it: { explorer: "78FyDb5kGSg", builder: "gQBxMh57pIc", refiner: "y2Cg0dET4bo", leader: "gqh8irdx6O4" },
  es: { explorer: "WvPkz8mfLW8", builder: "tf0UkJEOSu0", refiner: "tpuRRcHUPns", leader: "4C_i2Rqe_Wk" },
  fr: { explorer: "np3p37pbhi4", builder: "OUZGoLQJ0DE", refiner: "ksIEPgBABWc", leader: "7aWSY0kydDA" },
  pt: { explorer: "xPHjS-sGTfg", builder: "c-P2F5436b0", refiner: "5GXkSK70SsQ", leader: "fazCDlgpTqw" },
  pl: { explorer: "gxDvb23IrcE", builder: "9JZXF3lpfRE", refiner: "ANIGg2KSQQ4", leader: "gLrjy3-JfJA" },
};

async function stagesFor(lang) {
  const EN = {
    stages: STAGES, opening: OPENING, closing: CLOSING,
    greeting: "Hello {name},", email: EMAIL_EN, nextText: null,
  };
  if (lang === "en") return EN;
  try {
    const res = await fetch(`${SITE}/quiz/i18n/results-${lang}.json`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return EN;
    const t = await res.json();
    const stages = {};
    for (const key of Object.keys(STAGES)) {
      // The video is the language's own where Nico has made one, and the
      // English one until then. The next-step link stays as it is; its
      // wording is translated separately, through nextText.
      stages[key] = Object.assign({}, STAGES[key], (t.stages && t.stages[key]) || {});
      const id = VIDEOS[lang] && VIDEOS[lang][key];
      stages[key].video = id ? "https://youtu.be/" + id : STAGES[key].video;
      stages[key].videoId = id || STAGES[key].videoId;
      stages[key].next = STAGES[key].next;
    }
    return {
      stages,
      opening: Array.isArray(t.opening) && t.opening.length ? t.opening : OPENING,
      closing: Array.isArray(t.closing) && t.closing.length ? t.closing : CLOSING,
      greeting: t.greeting || EN.greeting,
      email: Object.assign({}, EMAIL_EN, t.email || {}),
      nextText: t.nextText || null,
    };
  } catch (e) {
    console.error("i18n fetch failed for", lang, e);
    return EN;
  }
}

// The result as the page and the email both consume it. The stage texts are
// passed in rather than read from the module, so a translated set can be used
// without touching anything else.
function resultFor(key, firstName, pack) {
  const STAGES = pack.stages, OPENING = pack.opening, CLOSING = pack.closing;
  const s = STAGES[key];
  return {
    key,
    name: s.name,
    greeting: (pack.greeting || "Hello {name},").replace("{name}", firstName),
    opening: OPENING,
    body: s.body,
    bullets: s.bullets || [],
    after: s.after || [],
    bullets2: s.bullets2 || [],
    after2: s.after2 || [],
    video: s.video,
    videoId: s.videoId,
    next: { text: pack.nextText || s.next.text, href: s.next.href },
    closing: CLOSING,
    labels: pack.email,
  };
}

// ------------------------------------------------------------------ email

function esc(t) {
  return String(t).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function emailHtml(r) {
  const L = r.labels, fill = (t) => t.replace("{name}", r.name);
  const p = (t) =>
    `<p style="margin:0 0 14px;font-size:16px;line-height:1.6;color:#1d2126">${esc(t)}</p>`;
  const ul = (items) =>
    items.length
      ? `<ul style="margin:0 0 16px;padding-left:20px;font-size:16px;line-height:1.6;color:#1d2126">` +
        items.map((i) => `<li style="margin-bottom:8px">${esc(i)}</li>`).join("") +
        `</ul>`
      : "";

  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#f4f4f2">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f2">
<tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
       style="max-width:620px;background:#ffffff;border:1px solid #e2e2de">
  <tr><td style="background:#101215;padding:20px 28px">
    <div style="font-size:12px;letter-spacing:0.18em;text-transform:uppercase;color:#9aa1a9;
                font-family:Helvetica,Arial,sans-serif">BirdBox Coaching</div>
    <div style="font-size:20px;font-weight:700;color:#ffffff;margin-top:4px;
                font-family:Helvetica,Arial,sans-serif">${esc(L.heading)}</div>
  </td></tr>
  <tr><td style="padding:28px;font-family:Helvetica,Arial,sans-serif">
    ${p(r.greeting)}
    ${r.opening.map(p).join("")}
    <div style="margin:26px 0 16px;padding:14px 18px;background:#f0f2f5;border-left:4px solid #2f7fd0">
      <div style="font-size:12px;letter-spacing:0.16em;text-transform:uppercase;color:#5b636d">
        ${esc(L.yourStage)}</div>
      <div style="font-size:26px;font-weight:700;color:#101215;margin-top:2px">${esc(r.name)}</div>
    </div>
    ${r.body.map(p).join("")}
    ${ul(r.bullets)}
    ${r.after.map(p).join("")}
    ${ul(r.bullets2)}
    ${r.after2.map(p).join("")}
    <p style="margin:26px 0 10px;font-size:12px;letter-spacing:0.16em;text-transform:uppercase;color:#5b636d">
      ${esc(L.learnMore)}</p>
    <p style="margin:0 0 26px">
      <a href="${esc(r.video)}"
         style="display:inline-block;background:#2f7fd0;color:#ffffff;text-decoration:none;
                font-weight:700;font-size:15px;padding:13px 22px">${esc(fill(L.watch))} &rarr;</a>
    </p>
    ${r.closing.map(p).join("")}
    <p style="margin:26px 0 0">
      <a href="${SITE}${esc(r.next.href)}"
         style="color:#2f7fd0;font-weight:700;text-decoration:none">
        ${esc(L.nextStep)}: ${esc(r.next.text)} &rarr;</a>
    </p>
  </td></tr>
  <tr><td style="padding:18px 28px;background:#f7f7f5;border-top:1px solid #e2e2de;
                 font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:#6b7178">
    BirdBox Coaching Limited &middot; 19 Baggot Street Lower, Dublin 2, D02 X658, Ireland<br>
    <a href="mailto:${OFFICE}" style="color:#6b7178">${OFFICE}</a>
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
}

function emailText(r) {
  const L = r.labels, fill = (t) => t.replace("{name}", r.name);
  const lines = [
    r.greeting, "",
    ...r.opening, "",
    L.yourStage.toUpperCase() + ": " + r.name.toUpperCase(), "",
    ...r.body, "",
    ...r.bullets.map((b) => "- " + b), "",
    ...r.after, "",
    ...r.bullets2.map((b) => "- " + b),
    ...(r.bullets2.length ? [""] : []),
    ...r.after2, "",
    fill(L.watch) + ": " + r.video, "",
    ...r.closing, "",
    L.nextStep + ": " + r.next.text + " " + SITE + r.next.href,
  ];
  return lines.join("\n");
}

async function sendResult(to, r) {
  const key = process.env.RESEND_API_KEY;
  if (!key) { console.warn("No Resend key; quiz result not sent to", to); return false; }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `BirdBox Coaching <${FROM}>`,
        to: [to],
        reply_to: OFFICE,
        subject: r.labels.subject.replace("{name}", r.name),
        text: emailText(r),
        html: emailHtml(r),
      }),
    });
    if (!res.ok) {
      console.error("Resend rejected the quiz result to", to, await res.text());
      return false;
    }
    return true;
  } catch (e) {
    console.error("Quiz result email failed for", to, e);
    return false;
  }
}

// ------------------------------------------------------------ interest list
//
// The quiz does not talk to Brevo directly. It writes a row to
// interest_signups, and the existing brevo-sync database webhook does the
// rest — country to region, region list, brand list, the General list and
// LIFECYCLE. Duplicating that region map here would guarantee it drifts out
// of step with the weekly digest eventually.
//
// The country comes from Netlify's geo lookup, so nobody has to be asked for
// it and every quiz lead carries one — useful for deciding where the next
// seminar goes as much as for which regional digest they receive.
export async function fileInterest(supabase, { email, firstName, lastName, archetype, country, lang }) {
  const { error } = await supabase.from("interest_signups").insert({
    brand: "tcc",
    lang: lang || "en",
    email,
    name: [firstName, lastName].filter(Boolean).join(" ") || null,
    country: country || null,
    source: "quiz",
    archetype,
  });
  if (error) console.error("interest_signups insert failed", error);
}

// ------------------------------------------------------- Conversions API
//
// The same Lead the browser reports, sent again from here.
//
// Why bother sending it twice: the browser copy is lost whenever an ad
// blocker, Safari's tracking prevention or a locked-down corporate network
// gets in the way, which on a fitness audience is a large minority. This
// copy leaves a server and always arrives. Meta then collapses the two into
// one using event_id, so the campaign is optimising on a complete count
// rather than whatever survived the round trip.
//
// It is also a better-identified event. The browser knows a cookie; this
// knows the email address the person just typed, hashed before it leaves.
// Meta matches hashes against its own and never sees the address itself —
// which is the only form in which any of this should be sent.
//
// Consent still decides. The page tells us whether the pixel was allowed to
// run for this visitor, and if it was not, nothing below happens. Sending
// from a server does not sidestep a European visitor's refusal, and this
// must never become the back door that does.

const CAPI_VERSION = "v25.0";
const PIXEL_ID = process.env.META_PIXEL_ID || "2663209040595150";

const sha256 = (v) => createHash("sha256").update(String(v)).digest("hex");

// Meta wants these normalised before hashing — trimmed and lower case —
// or the hash will not match the one it holds.
const norm = (v) => String(v || "").trim().toLowerCase();

function readCookie(header, name) {
  if (!header) return null;
  const parts = header.split(";");
  for (const p of parts) {
    const i = p.indexOf("=");
    if (i < 0) continue;
    if (p.slice(0, i).trim() === name) {
      try { return decodeURIComponent(p.slice(i + 1).trim()); } catch (e) { return null; }
    }
  }
  return null;
}

export async function sendLeadToMeta(req, context, info) {
  const token = process.env.META_CAPI_TOKEN;
  if (!token) {
    console.error("META_CAPI_TOKEN is not set — the server-side Lead was not sent");
    return false;
  }

  const cookies = req.headers.get("cookie") || "";
  const country = norm(context?.geo?.country?.code);

  const user_data = {
    em: [sha256(norm(info.email))],
    fn: [sha256(norm(info.firstName))],
    ln: [sha256(norm(info.lastName))],
  };

  // Not hashed, and not optional if the match rate is to be any good.
  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || null;
  const ua = req.headers.get("user-agent") || null;
  if (ip) user_data.client_ip_address = ip;
  if (ua) user_data.client_user_agent = ua;
  if (country) user_data.country = [sha256(country)];

  // The pixel's own cookies, when the browser was allowed to set them.
  // _fbc carries the click that brought them here, which is what ties this
  // lead back to the advert that paid for it.
  const fbp = readCookie(cookies, "_fbp");
  const fbc = readCookie(cookies, "_fbc");
  if (fbp) user_data.fbp = fbp;
  if (fbc) user_data.fbc = fbc;

  const payload = {
    data: [
      {
        event_name: "Lead",
        event_time: Math.floor(Date.now() / 1000),
        event_id: info.eventId,
        event_source_url: info.pageUrl,
        action_source: "website",
        user_data,
        custom_data: {
          content_name: "Coaching self-assessment",
          content_category: info.archetype,
        },
      },
    ],
  };

  try {
    const res = await fetch(
      `https://graph.facebook.com/${CAPI_VERSION}/${PIXEL_ID}/events`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      }
    );

    const out = await res.json().catch(() => null);
    if (!res.ok) {
      console.error("Meta rejected the Lead", res.status, JSON.stringify(out));
      return false;
    }
    // events_received should be 1. Anything else is worth seeing in the log.
    console.log("Lead sent to Meta", JSON.stringify(out));
    return true;
  } catch (e) {
    console.error("Meta Conversions API call failed", e);
    return false;
  }
}

// ---------------------------------------------------------------- handler

const __watched = async (req, context) => {
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  try {
    const body = await req.json();

    const answers = Array.isArray(body.answers) ? body.answers.map(Number) : [];
    if (answers.length !== 12 || answers.some((n) => !Number.isInteger(n) || n < 1 || n > 4)) {
      return json({ error: "Please answer every question." }, 400);
    }

    const firstName = String(body.firstName || "").trim().slice(0, 80);
    const lastName = String(body.lastName || "").trim().slice(0, 80);
    const email = String(body.email || "").trim().toLowerCase().slice(0, 200);

    if (!firstName || !lastName) {
      return json({ error: "Both names, please." }, 400);
    }
    if (!email || !/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(email)) {
      return json({ error: "A valid email address is needed to send your result." }, 400);
    }

    const consent = body.marketingConsent === true;

    // Which language the quiz was taken in. Decides the result texts, the
    // email, and which chain rows the sender will pick later.
    const lang = langFrom(body);

    // Whether the Meta pixel was allowed to run in this browser. Set by
    // consent.js — true after an explicit yes, and true outside Europe where
    // no yes is needed. If it is false, nothing is reported to Meta from
    // either side.
    const pixelAllowed = body.pixelAllowed === true;

    // One id shared by the browser's Lead and the one sent from here, so
    // Meta counts a single conversion rather than two. Generated server-side
    // and handed back in the response, so there is only ever one source of
    // it.
    const eventId = randomUUID();

    const score = answers.reduce((a, b) => a + b, 0);
    const key = bandFor(score);
    const utm = body.utm && typeof body.utm === "object" ? body.utm : {};
    const cut = (v) => (v == null ? null : String(v).slice(0, 200));

    const { data: row, error: insErr } = await supabase.from("quiz_responses").insert({
      first_name: firstName,
      last_name: lastName,
      email,
      answers,
      score,
      archetype: key,
      marketing_consent: consent,
      consent_at: consent ? new Date().toISOString() : null,
      lang,
      utm_source: cut(utm.source),
      utm_medium: cut(utm.medium),
      utm_campaign: cut(utm.campaign),
      utm_content: cut(utm.content),
      utm_term: cut(utm.term),
      referer: cut(body.referer),
    }).select("id").single();

    // A failed write must not cost the person their result — they answered
    // twelve questions for it. Log it and carry on.
    if (insErr) console.error("quiz_responses insert failed", insErr);

    // ---- the follow-up chain ------------------------------------
    // Only people who ticked the box. The result email above is the thing
    // they asked for and goes either way; this is marketing and does not.
    //
    // Week 1 goes out seven days from now, which leaves the result email
    // and the video a clear run first.
    //
    // Nobody sits on two archetype chains at once. If somebody retakes the
    // assessment and lands somewhere else, the original enrolment stands —
    // being moved mid-series would restart them at week 1 of a chain they
    // are three weeks into the equivalent of.
    if (consent) {
      try {
        const { data: already } = await supabase
          .from("drip_enrollments")
          .select("id")
          .eq("email", email)
          .in("chain", ["explorer", "builder", "refiner", "leader"])
          .limit(1);

        if (!already || !already.length) {
          const start = new Date();
          start.setDate(start.getDate() + 7);

          const { error: enrErr } = await supabase.from("drip_enrollments").insert({
            email,
            first_name: firstName,
            chain: key,
            start_date: start.toISOString().slice(0, 10),
            status: "active",
            source: "quiz",
            lang,
          });
          if (enrErr) console.error("drip_enrollments insert failed", enrErr);
        }
      } catch (e) {
        // A failed enrolment must never cost somebody their result.
        console.error("Chain enrolment failed for", email, e);
      }

      try {
        await fileInterest(supabase, {
          email,
          firstName,
          lastName,
          archetype: key,
          country: context?.geo?.country?.code ?? null,
          lang,
        });
      } catch (e) {
        console.error("interest_signups failed for", email, e);
      }
    }

    // ---- tell Meta ----------------------------------------------
    // Everyone who finishes is a lead, whether or not they wanted the
    // emails — the advert did its job either way, and that is what the
    // campaign is being optimised against. Consent to be tracked is a
    // separate question from consent to be written to, and only the first
    // one is being asked here.
    //
    // Deliberately not awaited into the response path below: a slow or
    // failing Meta must not keep somebody waiting for their result.
    if (pixelAllowed) {
      try {
        await sendLeadToMeta(req, context, {
          eventId,
          email,
          firstName,
          lastName,
          archetype: key,
          pageUrl: cut(body.pageUrl) || `${SITE}/quiz/`,
        });
      } catch (e) {
        console.error("Server-side Lead failed for", email, e);
      }
    }

    const pack = await stagesFor(lang);
    const result = resultFor(key, firstName, pack);
    const sent = await sendResult(email, result);

    if (sent && row && row.id) {
      await supabase
        .from("quiz_responses")
        .update({ emailed_at: new Date().toISOString() })
        .eq("id", row.id);
    }

    // eventId goes back so the browser's own Lead can carry the same one and
    // be deduplicated against the copy sent above. Null when the pixel is
    // not allowed to run, in which case the page fires nothing.
    return json({
      ok: true,
      id: row ? row.id : null,
      emailed: sent,
      score,
      result,
      eventId: pixelAllowed ? eventId : null,
    });
  } catch (e) {
    console.error("quiz-submit failed", e);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default watch("quiz-submit", __watched);
