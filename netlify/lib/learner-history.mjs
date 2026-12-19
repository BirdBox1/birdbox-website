// What a learner has already done with BirdBox (Nathan, 20 Nov 2026), so
// the seminar confirmation can say "you already have a login from your
// TGC online course" rather than treating everyone as new.
//
// Looks at: online courses (BirdBox Learn and LearnWorlds), programming in
// the app, and other live seminars and workshops (our own bookings, the
// old SimpleCert certificates and the RegFox attendee lists). Matched on
// the booking email only.

import { db } from "./directory.mjs";

const NAME = { tgc: "TGC", tcc: "TCC", tec: "TEC", twc: "TWC" };
const level = (l) => { const d = String(l || "").replace(/\D/g, ""); return d ? " Level " + d : ""; };

export async function learnerHistory(email, { exceptCourseId } = {}) {
  const e = String(email || "").trim().toLowerCase();
  const like = e.replace(/[%_\\]/g, "\\$&");
  const out = { online: [], onlineKeys: [], programming: false, seminars: [], any: false };
  if (!e) return out;

  const safe = (p) => p.then((r) => r.data || []).catch(() => []);

  const [enrolments, regs, pastCerts, pastAtt, athletes] = await Promise.all([
    safe(db.from("learn_enrolments").select("learn_courses(brand, level, title)").ilike("email", like)),
    safe(db.from("registrations").select("course_id, status, courses!registrations_course_id_fkey(brand, level, type, city, starts_at)").ilike("email", like).neq("status", "cancelled")),
    safe(db.from("past_certificates").select("brand, level, kind, awarded_on").ilike("email", like).is("revoked_at", null)),
    safe(db.from("past_attendees").select("brand, level, event_date, place, status").ilike("email", like).is("revoked_at", null)),
    safe(db.schema("train").from("athletes").select("id").ilike("email", like).limit(5)),
  ]);

  // online courses
  const online = new Set();
  for (const r of enrolments) {
    const c = r.learn_courses; if (!c) continue;
    online.add(`${NAME[c.brand] || "BirdBox"}${level(c.level)} online course`);
    out.onlineKeys.push(c.brand + level(c.level));
  }
  out.online = [...online];

  // programming in the app
  const ids = athletes.map((a) => a.id);
  if (ids.length) {
    const has = async (t) => {
      const { count } = await db.schema("train").from(t).select("id", { count: "exact", head: true }).in("athlete_id", ids);
      return (count || 0) > 0;
    };
    try { out.programming = (await has("enrolments")) || (await has("purchases")); } catch { /* leave false */ }
  }

  // other seminars and workshops, newest first, one line each
  const seen = new Set(), seminars = [];
  const add = (brand, lvl, workshop, city, when) => {
    const label = `${NAME[brand] || "BirdBox"}${workshop ? " workshop" : level(lvl) + " seminar"}`;
    const year = when ? String(when).slice(0, 4) : "";
    const key = label + year;
    if (seen.has(key)) return;
    seen.add(key);
    seminars.push({ label, key: workshop ? null : brand + level(lvl), city: city || null, year, when: String(when || "") });
  };
  for (const r of regs) {
    if (r.course_id === exceptCourseId || !r.courses) continue;
    if (String(r.courses.starts_at || "") > new Date().toISOString()) continue;   // only ones already done
    add(r.courses.brand, r.courses.level, r.courses.type === "workshop", r.courses.city, r.courses.starts_at);
  }
  for (const c of pastCerts) {
    // an old SimpleCert certificate for an online course is an online course, not a seminar
    if (c.kind === "online") {
      const label = `${NAME[c.brand] || "BirdBox"}${level(c.level)} online course`;
      if (!out.online.includes(label)) out.online.push(label);
      out.onlineKeys.push(c.brand + level(c.level));
      continue;
    }
    add(c.brand, c.level === "advanced" ? "" : c.level, false, null, c.awarded_on);
  }
  for (const a of pastAtt) if (a.status === "Completed") add(a.brand, a.level, false, a.place, a.event_date);
  out.seminars = seminars.sort((a, b) => b.when.localeCompare(a.when));

  out.any = out.online.length > 0 || out.programming || out.seminars.length > 0;
  return out;
}

// "your TGC Level 1 online course, your BirdBox programming and your TCC
// Level 1 seminar (Madrid, 2024)": at most three things, newest seminar first.
// lang "es": the same in Spanish, for a booking made on the Spanish site
// (14 Dec 2026), e.g. "tu curso online de TGC Level 1 y tu programación de
// BirdBox".
const ES_LABEL = (label) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => "curso online de " + b + (d ? " Level " + d : ""))
  .replace(/^(\w+) Level (\d+) seminar$/, "seminario de $1 Level $2")
  .replace(/^(\w+) seminar$/, "seminario de $1")
  .replace(/^(\w+) workshop$/, "taller de $1");
const ES_NAME = (name) => name; // "Level" kept, as CrossFit Spain writes it (17 Dec 2026)
// lang "it" (15 Dec 2026): "il tuo corso online di TGC Level 1" ("Level", as CrossFit Italy writes it, 17 Dec 2026)
const IT_LABEL = (label) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => "corso online di " + b + (d ? " Level " + d : ""))
  .replace(/^(\w+) Level (\d+) seminar$/, "seminario di $1 Level $2")
  .replace(/^(\w+) seminar$/, "seminario di $1")
  .replace(/^(\w+) workshop$/, "workshop di $1");
const IT_NAME = (name) => name;
// lang "de" (15 Dec 2026): "deinen TGC Level 1 Online-Kurs"; German keeps "Level"
const DE_LABEL = (label) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => b + (d ? " Level " + d : "") + " Online-Kurs")
  .replace(/^(\w+) Level (\d+) seminar$/, "$1 Level $2 Seminar")
  .replace(/^(\w+) seminar$/, "$1 Seminar")
  .replace(/^(\w+) workshop$/, "$1 Workshop");
// lang "ko" (15 Dec 2026): "TGC Level 1 온라인 과정"; Korean keeps "Level" as CrossFit Korea does
const KO_LABEL = (label) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => b + (d ? " Level " + d : "") + " 온라인 과정")
  .replace(/^(\w+) Level (\d+) seminar$/, "$1 Level $2 세미나")
  .replace(/^(\w+) seminar$/, "$1 세미나")
  .replace(/^(\w+) workshop$/, "$1 워크숍");
// lang "zh-tw" / "zh-cn" (18 Dec 2026): "TGC Level 1 線上課程"; Chinese keeps "Level"
const ZH_LABEL = (label, cn) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => b + (d ? " Level " + d : "") + (cn ? " 线上课程" : " 線上課程"))
  .replace(/^(\w+) Level (\d+) seminar$/, cn ? "$1 Level $2 研修课程" : "$1 Level $2 研習課程")
  .replace(/^(\w+) seminar$/, cn ? "$1 研修课程" : "$1 研習課程")
  .replace(/^(\w+) workshop$/, "$1 工作坊");
// lang "nl" (18 Dec 2026): "je TGC Level 1 online cursus"; Dutch keeps "Level"
const NL_LABEL = (label) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => b + (d ? " Level " + d : "") + " online cursus")
  .replace(/^(\w+) Level (\d+) seminar$/, "$1 Level $2 seminar")
  .replace(/^(\w+) seminar$/, "$1 seminar")
  .replace(/^(\w+) workshop$/, "$1 workshop");
// lang "ja" (15 Dec 2026): "TGC レベル1のオンラインコース"; Japanese writes レベル as CrossFit Japan does
const JA_LABEL = (label) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => b + (d ? " レベル" + d : "") + "のオンラインコース")
  .replace(/^(\w+) Level (\d+) seminar$/, "$1 レベル$2のセミナー")
  .replace(/^(\w+) seminar$/, "$1のセミナー")
  .replace(/^(\w+) workshop$/, "$1のワークショップ");
const JA_NAME = (name) => name.replace(/ Level (\d+)$/, " レベル$1");
// lang "pl" (15 Dec 2026): "twój kurs online TGC Level 1"; Polish keeps "Level"
const PL_LABEL = (label) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => "kurs online " + b + (d ? " Level " + d : ""))
  .replace(/^(\w+) Level (\d+) seminar$/, "seminarium $1 Level $2")
  .replace(/^(\w+) seminar$/, "seminarium $1")
  .replace(/^(\w+) workshop$/, "warsztat $1");
// lang "pt" (15 Dec 2026): "o teu curso online TGC Level 1"; Portuguese keeps "Level"
const PT_LABEL = (label) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => "curso online " + b + (d ? " Level " + d : ""))
  .replace(/^(\w+) Level (\d+) seminar$/, "seminário $1 Level $2")
  .replace(/^(\w+) seminar$/, "seminário $1")
  .replace(/^(\w+) workshop$/, "workshop $1");
// "o teu X, a tua Y e o teu Z" -> "do teu X, da tua Y e do teu Z" (after "através")
const PT_DE = (l) => l.replace(/(^|, | e )o teu /g, "$1do teu ").replace(/(^|, | e )a tua /g, "$1da tua ");
// lang "fr" (15 Dec 2026): "votre cours en ligne TGC Level 1"; the French
// team keeps "Level" in course names
const FR_LABEL = (label) => label
  .replace(/^(\w+)( Level (\d+))? online course$/, (m, b, l, d) => "cours en ligne " + b + (d ? " Level " + d : ""))
  .replace(/^(\w+) Level (\d+) seminar$/, "séminaire $1 Level $2")
  .replace(/^(\w+) seminar$/, "séminaire $1")
  .replace(/^(\w+) workshop$/, "atelier $1");

export function historyLine(h, lang = "en") {
  const es = lang === "es", fr = lang === "fr", it = lang === "it", de = lang === "de", pt = lang === "pt", pl = lang === "pl", ja = lang === "ja", ko = lang === "ko", zh = /^zh/.test(lang), cn = lang === "zh-cn", nl = lang === "nl";
  const item = (label) => es ? "tu " + ES_LABEL(label) : fr ? "votre " + FR_LABEL(label)
    : it ? "il tuo " + IT_LABEL(label) : de ? (/ seminar$/.test(label) ? "dein " : "deinen ") + DE_LABEL(label) : pt ? "o teu " + PT_LABEL(label) : pl ? (/ seminar$/.test(label) ? "twoje " : "twój ") + PL_LABEL(label) : ja ? JA_LABEL(label) : ko ? KO_LABEL(label) : zh ? ZH_LABEL(label, cn) : nl ? "je " + NL_LABEL(label) : "your " + label;
  const parts = [];
  for (const o of h.online.slice(0, 2)) parts.push(item(o));
  if (h.programming) parts.push(es ? "tu programación de BirdBox" : fr ? "votre programmation BirdBox" : it ? "la tua programmazione BirdBox" : de ? "dein BirdBox Programming" : pt ? "a tua programação BirdBox" : pl ? "twoje programowanie BirdBox" : ja ? "BirdBoxのプログラミング" : ko ? "BirdBox 프로그래밍" : zh ? (cn ? "BirdBox 训练计划" : "BirdBox 課表") : nl ? "je BirdBox-programmering" : "your BirdBox programming");
  const s = h.seminars[0];
  if (s) parts.push(item(s.label) + (s.city || s.year ? (ja || zh ? "（" + [s.city, s.year].filter(Boolean).join(ja ? "、" : "，") + "）" : " (" + [s.city, s.year].filter(Boolean).join(", ") + ")") : ""));
  const list = parts.slice(0, 3);
  if (list.length <= 1) return list.join("");
  if (ja || zh) return list.join("、");
  if (ko) return list.join(", ");
  return list.slice(0, -1).join(", ") + (es ? " y " : fr ? " et " : it ? " e " : de ? " und " : pt ? " e " : pl ? " i " : nl ? " en " : " and ") + list[list.length - 1];
}

// The first line under "Your BirdBox Learn account" for someone we know
// (Nathan, 20 Nov 2026). It recognises the same course done before:
//   a past seminar of this course -> great to see you retaking it
//   this course online            -> great to see you taking it live
//   anything else                 -> we know you from ...
export function welcomeBack(h, course, lang = "en") {
  const key = String(course.brand || "").toLowerCase() + level(course.level);
  const name = (NAME[course.brand] || "BirdBox") + level(course.level);
  // the first time they took it (seminars are newest first)
  const same = h.seminars.filter((s) => s.key === key).pop();
  if (lang === "es") {
    const n = ES_NAME(name);
    if (same) return "Nos alegra mucho volver a verte: has decidido repetir " + n +
      (same.city || same.year ? " (la primera vez fue" + (same.city ? " en " + same.city : "") + (same.year ? (same.city ? ", en " : " en ") + same.year : "") + ")" : "") + ".";
    if (h.onlineKeys.includes(key)) return "Nos alegra mucho volver a verte y que hagas " + n + " en presencial después del curso online.";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, "es");
    return l ? "Nos alegra volver a verte: te conocemos por " + l + "." : "Nos alegra volver a verte.";
  }
  if (lang === "de") {
    // Michaela, 15 Dec 2026: "(das erste Mal war 2024 in Valencia)"
    if (same) return "Schön, dass du wieder dabei bist! Du machst " + name + " noch einmal" +
      (same.city || same.year ? " (das erste Mal war" + (same.year ? " " + same.year : "") + (same.city ? " in " + same.city : "") + ")" : "") + ".";
    if (h.onlineKeys.includes(key)) return "Schön, dass du wieder dabei bist – und toll, dass du " + name + " nach dem Online-Kurs jetzt live machst.";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, "de");
    return l ? "Schön, dass du wieder dabei bist! Wir kennen dich durch " + l + "." : "Schön, dass du wieder dabei bist!";
  }
  if (lang === "nl") {
    if (same) return "Leuk dat je er weer bij bent! Je doet " + name + " opnieuw" +
      (same.city || same.year ? " (de eerste keer was" + (same.year ? " in " + same.year : "") + (same.city ? " in " + same.city : "") + ")" : "") + ".";
    if (h.onlineKeys.includes(key)) return "Leuk dat je er weer bij bent – en mooi dat je " + name + " na de online cursus nu live doet.";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, "nl");
    return l ? "Leuk dat je er weer bij bent! We kennen je van " + l + "." : "Leuk dat je er weer bij bent!";
  }
  if (lang === "ko") {
    if (same) return "다시 뵙게 되어 반갑습니다. " + name + " 과정을 재수강하시는군요" +
      (same.city || same.year ? " (첫 수강: " + [same.city, same.year].filter(Boolean).join(", ") + ")" : "") + ".";
    if (h.onlineKeys.includes(key)) return "다시 뵙게 되어 반갑습니다. 온라인 과정에 이어 " + name + " 과정을 대면으로 수강하시는군요.";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, "ko");
    return l ? "다시 뵙게 되어 반갑습니다. 이전에 함께한 과정: " + l + "." : "다시 뵙게 되어 반갑습니다.";
  }
  if (lang === "zh-tw" || lang === "zh-cn") {
    const cn = lang === "zh-cn";
    if (same) return (cn ? "很高兴再次见到你！你决定再上一次 " : "很高興再次見到你！你決定再上一次 ") + name +
      (same.city || same.year ? (cn ? "（第一次是" : "（第一次是") + [same.city, same.year].filter(Boolean).join("，") + "）" : "") + "。";
    if (h.onlineKeys.includes(key)) return cn ? "很高兴再次见到你！上完线上课程后，这次来参加 " + name + " 线下课程。" : "很高興再次見到你！上完線上課程後，這次來參加 " + name + " 實體課程。";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, lang);
    return l ? (cn ? "很高兴再次见到你！我们通过 " : "很高興再次見到你！我們透過 ") + l + (cn ? " 认识你。" : " 認識你。") : (cn ? "很高兴再次见到你！" : "很高興再次見到你！");
  }
  if (lang === "ja") {
    const n = JA_NAME(name);
    if (same) return "おかえりなさい。" + n + "を再受講されるのですね" +
      (same.city || same.year ? "（前回：" + [same.city, same.year].filter(Boolean).join("、") + "）" : "") + "。";
    if (h.onlineKeys.includes(key)) return "おかえりなさい。オンラインコースに続いて、" + n + "を対面で受講されるのですね。";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, "ja");
    return l ? "おかえりなさい。" + l + "でお世話になりました。" : "おかえりなさい。";
  }
  if (lang === "pl") {
    if (same) return "Miło cię znowu widzieć – ponownie bierzesz udział w " + name +
      (same.city || same.year ? " (pierwszy raz: " + [same.city, same.year].filter(Boolean).join(", ") + ")" : "") + ".";
    if (h.onlineKeys.includes(key)) return "Miło cię znowu widzieć – po kursie online robisz teraz " + name + " na żywo.";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, "pl");
    return l ? "Miło cię znowu widzieć! Już się znamy: " + l + "." : "Miło cię znowu widzieć.";
  }
  if (lang === "pt") {
    if (same) return "Que bom voltar a ver-te: decidiste repetir o " + name +
      (same.city || same.year ? " (a primeira vez foi" + (same.city ? " em " + same.city : "") + (same.year ? (same.city ? ", em " : " em ") + same.year : "") + ")" : "") + ".";
    if (h.onlineKeys.includes(key)) return "Que bom voltar a ver-te e saber que vais fazer o " + name + " presencialmente depois do curso online.";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, "pt");
    return l ? "Que bom voltar a ver-te: conhecemos-te através " + PT_DE(l) + "." : "Que bom voltar a ver-te.";
  }
  if (lang === "it") {
    const n = IT_NAME(name);
    if (same) return "Bentornato/a: hai deciso di rifare " + n +
      (same.city || same.year ? " (la prima volta" + (same.city ? " a " + same.city : "") + (same.year ? (same.city ? ", nel " : " nel ") + same.year : "") + ")" : "") + ".";
    if (h.onlineKeys.includes(key)) return "Bentornato/a: che bello vederti seguire " + n + " in presenza dopo il corso online.";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, "it");
    return l ? "Bentornato/a: ti conosciamo per " + l + "." : "Bentornato/a.";
  }
  if (lang === "fr") {
    if (same) return "Ravis de vous revoir : vous avez décidé de refaire " + name +
      (same.city || same.year ? " (la première fois, c’était" + (same.city ? " à " + same.city : "") + (same.year ? (same.city ? ", en " : " en ") + same.year : "") + ")" : "") + ".";
    if (h.onlineKeys.includes(key)) return "Ravis de vous revoir, et de vous voir suivre " + name + " en présentiel après le cours en ligne.";
    const rest = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
    const l = historyLine(rest, "fr");
    return l ? "Ravis de vous revoir : nous vous connaissons grâce à " + l + "." : "Ravis de vous revoir.";
  }
  if (same) {
    return "Welcome back, it is great to see you have decided to retake " + name +
      (same.city || same.year ? " (you first took it" + (same.city ? " in " + same.city : "") + (same.year ? (same.city ? ", " : " in ") + same.year : "") + ")" : "") + ".";
  }
  if (h.onlineKeys.includes(key)) {
    return "Welcome back, it is great to see you taking " + name + " live after the online course.";
  }
  const others = { ...h, online: h.online.filter((o) => !o.startsWith(name + " ")) };
  const line = historyLine(others);
  return line ? "Welcome back, we know you from " + line + "." : "Welcome back.";
}
