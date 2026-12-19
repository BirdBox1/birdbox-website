// netlify/functions/blog-translate-background.mjs
//
// The blog in other languages (Nathan, 14 Dec 2026): posts are only
// ever written in English. Every hour this finds each published post
// that has no translation yet, or whose English has changed since it
// was translated, and translates it into each website language. The
// translation is stored in blog_post_translations and shown on
// /es/blog/... with a line saying it was translated automatically and
// a link to the English original.
//
// The name ends in -background so Netlify gives it up to fifteen
// minutes; a long post takes a while. It does a few posts per run, so
// a first run over every old post spreads across a few hours.
//
// What is translated: the title, the summary, the author's short bio,
// headings, paragraphs, picture captions and download labels. What is
// not: names, references (titles of papers stay as published), links
// and pictures.
import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

// Same model as the feedback email translation.
const MODEL = "claude-sonnet-4-6";

// The website's languages (must match LANGUAGES in /i18n/core.js).
const LANGUAGES = {
  es: "Spanish (neutral, suitable for Spain and Latin America; use tú; keep \"Level 1\" in English, as CrossFit Spain does; keep course names and movement names in English; \"box\" for a CrossFit gym; \"en la sala\" for on the gym floor; \"indicaciones\" for cues; \"escalado\" for scaling; \"feedback\" stays)",
  fr: "French (for France, Belgium, Switzerland and Canada; use vous; keep \"Level 1\" and course names in English; say \"box\" for a CrossFit gym and \"coachs\" as the plural of coach; use the French CrossFit gym words: \"scaling\"/\"scaler\", \"cues\", \"dans la salle\" for on the gym floor, \"WOD\", \"programmation\")",
  it: "Italian (use tu; keep \"Level 1\" in English, as CrossFit Italy does; keep course names and movement names in English; \"palestra\" for a gym, \"box\" for a CrossFit gym; \"coach\" is invariable; \"in sala\" for on the gym floor; keep \"cue\", \"drill\" and \"scaling\" in English)",
  ko: "Korean (polite 합니다 style; follow CrossFit Korea's own terms: keep \"Level 1\" in Latin letters, 운동선수 for athlete, 코치 for coach, 체조 for gymnastics, movement names in Hangul as CrossFit Korea writes them (풀업, 머슬업, 에어 스쿼트); keep course names and people's names in English)",
  nl: "Dutch (Netherlands, also natural for Flanders; informal je/jij; keep \"Level 1\", course names, people's names and CrossFit movement names in English (Muscle-up, Pull-up, Kipping); coach for coach, atleet for athlete, gym for a CrossFit gym (never box), programmering for programming)",
  "zh-tw": "Traditional Chinese for Taiwan (Taiwan vocabulary: 影片, 網站, 資訊, 部落格; use 你; keep \"Level 1\", course names, people's names and CrossFit movement names in English (Muscle-up, Pull-up, Kipping); 教練 for coach, 運動員 for athlete, 體操 for gymnastics, 健身房 for a CrossFit gym; full-width punctuation and 「」 quotes)",
  "zh-cn": "Simplified Chinese for mainland China (mainland vocabulary: 视频, 网站, 信息, 博客; use 你; keep \"Level 1\", course names, people's names and CrossFit movement names in English (Muscle-up, Pull-up, Kipping); 教练 for coach, 运动员 for athlete, 体操 for gymnastics, 健身房 for a CrossFit gym; full-width punctuation and “” quotes)",
  ja: "Japanese (polite です/ます; follow CrossFit Japan's own terms: \"レベル1\", movement names in katakana as CrossFit Japan writes them (スクワット, プルアップ, マッスルアップ); keep course names and people's names in English; コーチ for a coach, アスリート for an athlete)",
  pl: "Polish (use ty, lower-case pronouns; keep \"Level 1\", course names, \"coaching\" and movement names in English; \"trener\" for a coach, \"coachować\" for to coach; \"box\" for a CrossFit gym; no gendered forms about the reader)",
  pt: "European Portuguese (Portugal, not Brazil; use tu; keep \"Level 1\", course names, \"coaching\" and movement names in English; \"treinador\" for a coach; \"box\" for a CrossFit gym)",
  de: "German (use du; keep \"Level 1\", course names, Coach/Coaches, Programming, Skill, Scaling, Cue and movement names in English; \"Gym\" (das Gym, plural Gyms) for a CrossFit gym, never \"Box\", except in a person's own job title such as Box-Owner; \"Online-Kurs\"; \"Live-Seminar\"; neutral wording such as \"Teilnehmende\"; \"Skill\" is masculine (der Skill, eines neuen Skills); keep \"Strength & Conditioning\" in English; keep the punctuation of the English title, such as \"&\" and colons; check grammar and case endings and never translate word for word: idiomatic, not literal)",
};

// Posts per run, so one run stays well inside fifteen minutes.
const PER_RUN = 8;

// The parts of a post that get translated, in a fixed order.
function source(post) {
  const blocks = Array.isArray(post.blocks) ? post.blocks : [];
  const parts = [];
  blocks.forEach((b, i) => {
    if (!b || typeof b !== "object") return;
    if (["heading", "subheading", "text"].includes(b.type) && b.text) parts.push({ i, field: "text", en: b.text });
    if (b.type === "image" && b.caption) parts.push({ i, field: "caption", en: b.caption });
    if (b.type === "file" && b.label) parts.push({ i, field: "label", en: b.label });
  });
  return {
    title: post.title || "",
    excerpt: post.excerpt || "",
    author_bio: post.author_bio || "",
    parts,
  };
}

function hashOf(src) {
  return createHash("sha256").update(JSON.stringify(src)).digest("hex");
}

async function translate(src, language) {
  // Every piece is its own named field (p0, p1, ...), never a list:
  // a list of pieces kept coming back as one unreadable block of text
  // (15 Dec 2026), and single text fields always come back cleanly.
  const input = { title: src.title, excerpt: src.excerpt, author_bio: src.author_bio };
  src.parts.forEach((p, n) => { input["p" + n] = p.en; });
  const keys = Object.keys(input);

  const instruction = `
You are translating an article from the BirdBox Coaching blog into ${language}.
BirdBox teaches coaches: CrossFit-style strength and conditioning, gymnastics,
endurance and weightlifting. Readers are coaches and athletes.

Translate faithfully. Keep the author's meaning, tone and paragraph breaks
(\\n). Do not add, drop, summarise or explain anything. Keep in English:
people's names, gym names, course names (The Gymnastics Course, The Coaches
Course, The Endurance Course, The Weightlifting Course, BirdBox), and
CrossFit movement names that coaches normally say in English (for example
kipping pull-up, muscle-up, toes to bar, snatch, clean and jerk) unless
there is a common ${language.split(" ")[0]} name for it. Keep any web
addresses and numbers exactly as they are.

Give the translation through the save_translation tool: one field for each
field below (the same names), each holding that field's translation. An
empty field stays empty.

${JSON.stringify(input)}
`.trim();

  // The answer comes back through a tool rather than as typed-out JSON:
  // typed-out JSON broke whenever a translation contained a quote mark.
  const tool = {
    name: "save_translation",
    description: "Save the translated article, one field per piece.",
    input_schema: {
      type: "object",
      properties: Object.fromEntries(keys.map((k) => [k, { type: "string" }])),
      required: keys,
    },
  };

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 32000,
      tools: [tool],
      tool_choice: { type: "tool", name: tool.name },
      messages: [{ role: "user", content: instruction }],
    }),
  });
  if (!res.ok) throw new Error("translation service " + res.status + ": " + (await res.text()).slice(0, 300));
  const data = await res.json();
  if (data.stop_reason === "max_tokens") throw new Error("translation was cut off (post too long)");
  const got = (data.content || []).find((c) => c.type === "tool_use")?.input || {};
  const missing = src.parts.map((p, n) => "p" + n).filter((k) => typeof got[k] !== "string" || (!got[k].trim() && input[k].trim()));
  if (missing.length) {
    throw new Error(`translation came back with the wrong number of parts (${src.parts.length - missing.length} of ${src.parts.length})`);
  }
  return {
    title: got.title, excerpt: got.excerpt, author_bio: got.author_bio,
    parts: src.parts.map((p, n) => ({ n, text: got["p" + n] })),
  };
}

// One more try when the answer is incomplete: it is usually fine the
// second time, and a post that fails twice is tried again next hour.
async function translateWithRetry(src, language) {
  try {
    return await translate(src, language);
  } catch (e) {
    if (!/wrong number of parts/.test(e.message)) throw e;
    return await translate(src, language);
  }
}

// The post's blocks with the translated words put in place of the English.
function applyTo(post, src, out) {
  const blocks = JSON.parse(JSON.stringify(post.blocks || []));
  const byN = new Map(out.parts.map((p) => [p.n, p.text]));
  src.parts.forEach((p, n) => {
    const t = byN.get(n);
    if (typeof t === "string" && t.trim()) blocks[p.i][p.field] = t;
  });
  return blocks;
}

const __watched = async () => {
  const { data: posts, error } = await supabase
    .from("blog_posts")
    .select("id, slug, title, excerpt, author_bio, blocks, published_at")
    .eq("status", "published")
    .order("published_at", { ascending: false });
  if (error) throw new Error("could not read posts: " + error.message);

  const { data: done, error: e2 } = await supabase
    .from("blog_post_translations")
    .select("post_id, lang, source_hash");
  if (e2) throw new Error("could not read translations: " + e2.message);
  const have = new Map((done || []).map((r) => [r.post_id + "|" + r.lang, r.source_hash]));

  // newest first, so a newly published post is never stuck behind old ones
  const work = [];
  for (const post of posts || []) {
    const src = source(post);
    const hash = hashOf(src);
    for (const lang of Object.keys(LANGUAGES)) {
      if (have.get(post.id + "|" + lang) !== hash) work.push({ post, src, hash, lang });
    }
  }

  const results = [];
  const started = Date.now();
  for (const job of work.slice(0, PER_RUN)) {
    // stop starting new posts after 11 minutes, so the run is never cut
    // off at Netlify's 15-minute limit halfway through one
    if (Date.now() - started > 11 * 60 * 1000) break;
    try {
      const out = await translateWithRetry(job.src, LANGUAGES[job.lang]);
      const row = {
        post_id: job.post.id,
        lang: job.lang,
        title: out.title || job.src.title,
        excerpt: out.excerpt || null,
        author_bio: out.author_bio || null,
        blocks: applyTo(job.post, job.src, out),
        source_hash: job.hash,
        model: MODEL,
        translated_at: new Date().toISOString(),
      };
      const { error: e3 } = await supabase.from("blog_post_translations").upsert(row);
      if (e3) throw new Error(e3.message);
      results.push({ slug: job.post.slug, lang: job.lang, ok: true });
    } catch (e) {
      console.error("blog translation failed", job.post.slug, job.lang, e.message);
      results.push({ slug: job.post.slug, lang: job.lang, ok: false, error: e.message });
    }
  }

  // a failed post answers as an error, so the hourly health check tells info@
  const failed = results.some((r) => !r.ok);
  return new Response(JSON.stringify({ waiting: work.length, results }, null, 2), {
    status: failed ? 500 : 200,
    headers: { "Content-Type": "application/json" },
  });
};

// every hour, at twenty past
export const config = { schedule: "20 * * * *" };

export default watch("blog-translate-background", __watched);
