// netlify/functions/course-email-send.mjs
//
// Sends a coach's emails out of the portal.
//
//   POST { emailId }                        the pre-course email, to everyone
//   POST { emailId, registrationId }        one person: a welcome, or a
//                                           pre-course resend to somebody
//                                           the first send did not reach
//   POST { emailId }  where kind='host'     to the course's host
//
// Participants are emailed individually, from the lead coach, with
// info@ copied. Nobody ever appears in anyone else's To line.
//
// A host email goes to one address — the gym — rather than to a list.
// It is still the lead coach's to send: the gym has one point of
// contact, and an assistant emailing them separately would give them
// two. The RLS policy on course_emails says the same thing, so this
// check and the database agree.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

// Domains verified in Resend, where we may send as the coach.
const VERIFIED_DOMAINS = ["birdboxcoaching.com"];
const FALLBACK_FROM = process.env.ALERT_FROM || "alerts@send.birdboxcoaching.com";
const OFFICE = "info@birdboxcoaching.com";

// Resend allows ten requests a second. Firing a whole course off at
// once trips that and the surplus emails are simply dropped — which is
// what happened on TGC L1 Cumming, where three participants never got
// the pre-course email. So we go a few at a time with a gap in
// between, and retry anything that still comes back rate limited.
//
// Five at a time keeps the peak at half the allowance. Do not raise
// this without also raising the gap.
const CHUNK_SIZE = 5;
const CHUNK_GAP_MS = 800;
const MAX_RETRIES = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Logos have to be absolute URLs — an email client has no idea what
// site the message came from. Change this one line if the custom
// domain goes live.
const SITE_URL = (process.env.SITE_URL || "https://warm-beijinho-9a5b1c.netlify.app")
  .replace(/\/+$/, "");

// The brand the participant actually registered for, so the email
// carries the right identity. Filenames are case-sensitive on Netlify.
export const BRAND_LOGO = {
  tcc: { file: "tcc.png", alt: "The Coaches Course", accent: "#1f6fa8" },
  tgc: { file: "tgc.png", alt: "The Gymnastics Course", accent: "#c62f33" },
  tec: { file: "tec.png", alt: "The Endurance Course" },
  twc: { file: "twc.png", alt: "The Weightlifting Course" },
};

const __watched = async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  try {
    const staff = await requireStaff(req);
    if (!staff) return json({ error: "Not authorised" }, 401);

    const input = await req.json();
    if (input.test) return await sendTestToSelf(staff, input);

    const { emailId, attendedOnly, registrationId } = input;
    if (!emailId) return json({ error: "Missing email" }, 400);

    const { data: email } = await supabase
      .from("course_emails")
      .select("id, course_id, registration_id, kind, subject, body, status, " +
              "failed_registration_ids")
      .eq("id", emailId)
      .single();

    if (!email) return json({ error: "Email not found" }, 404);

    // A pre-course email that has gone out is finished as far as the
    // course is concerned, but one named person may still be owed it —
    // somebody the first send did not reach. That is the only way past
    // the guard below, and it sends to them alone.
    const resendTo = email.kind === "precourse" && registrationId
      ? registrationId
      : null;

    if (email.status === "sent" && !resendTo) {
      return json({ error: "This has already been sent." }, 409);
    }
    if (!email.body || !email.body.trim()) {
      return json({ error: "There is nothing to send." }, 409);
    }

    // "host" is the admin's discount-code email; "host_note" anything
    // the lead coach writes to the gym from the course page.
    const toHost = email.kind === "host" || email.kind === "host_note";

    // The same rule either way: the lead coach, or an admin.
    if (!(await isLeadOrAdmin(staff, email.course_id))) {
      return json({
        error: toHost
          ? "Only the lead coach can email the host"
          : "Only the lead coach can send to participants",
      }, 403);
    }

    const { data: course } = await supabase
      .from("courses")
      .select("id, brand, type, level, title, city, country, starts_at, host_name, host_email, host2_email")
      .eq("id", email.course_id)
      .single();

    const sender = senderFor(staff);
    const brand = BRAND_LOGO[String(course.brand || "").toLowerCase()] || null;

    // ---------- the host ----------
    if (toHost) {
      if (!course.host_email) {
        return json({
          error: "There is no host email on this course. Add one under Edit course details.",
        }, 409);
      }

      const subject = (email.subject || "").trim() || `${course.title}`;
      const text = personalise(email.body, {
        first_name: String(course.host_name || "there").split(" ")[0],
        last_name: "",
      });

      const result = await sendEmail({
        to: course.host_email,
        // the second host contact, if there is one, is copied in
        cc: secondHost(course),
        sender,
        subject,
        text,
        brand,
      });

      await supabase.from("course_emails").update({
        status: result.ok ? "sent" : "failed",
        sent_at: new Date().toISOString(),
        sent_by: staff.id,
        send_error: result.ok ? null : result.error,
        updated_at: new Date().toISOString(),
      }).eq("id", email.id);

      if (!result.ok) {
        return json({ error: `The email was not sent: ${result.error}` }, 502);
      }

      return json({
        ok: true, sent: 1, failed: 0, problems: [],
        sentTo: [course.host_email, ...secondHost(course)].join(", "), sentAs: sender.from,
      });
    }

    // ---------- participants ----------
    // One named person on a resend; one on a welcome; otherwise
    // everyone still on the course, or only those who turned up.
    let people = [];

    if (resendTo) {
      const { data } = await supabase
        .from("registrations")
        .select("id, first_name, last_name, email, payment_status, status, attended")
        .eq("id", resendTo)
        .eq("course_id", email.course_id);
      people = data || [];
      if (!people.length) {
        return json({ error: "That participant is not on this course." }, 404);
      }
    } else if (email.registration_id) {
      const { data } = await supabase
        .from("registrations")
        .select("id, first_name, last_name, email, payment_status, status, attended")
        .eq("id", email.registration_id);
      people = data || [];
    } else {
      const { data } = await supabase
        .from("registrations")
        .select("id, first_name, last_name, email, payment_status, status, attended")
        .eq("course_id", email.course_id)
        .not("payment_status", "in", '("refunded","failed")')
        .order("last_name");

      // Somebody cancelled or archived is no longer on the course, so
      // they should not be hearing about it. Filtered here rather than
      // in the query because older rows have no status at all.
      people = (data || []).filter((r) => (r.status || "active") === "active");

      // The follow-up talks about putting the weekend into practice,
      // which reads badly to somebody who did not attend it.
      if (attendedOnly) people = people.filter((r) => r.attended === true);
    }

    if (!people.length) {
      return json({
        error: attendedOnly
          ? "Nobody on this course is ticked as attended."
          : "There is nobody to send to.",
      }, 409);
    }

    const subject = (email.subject || "").trim() ||
      (email.kind === "welcome"
        ? `Looking forward to seeing you at ${course.title}`
        : `${course.title} — this weekend`);

    // On a course with the seminar offer, the follow-up must carry the
    // button. Coaches can rewrite or translate every word, but not
    // remove the one thing that gives each attendee their link.
    if (email.kind === "followup" && offerCourse(course) && !OFFER_MARK.test(email.body)) {
      return json({ error: "The 50% offer button is missing from the email. Put it back and send again." }, 409);
    }

    // The follow-up carries each attendee's own link to the online
    // course at the seminar rate, where the body asks for it.
    const offers = email.kind === "followup" && OFFER_MARK.test(email.body)
      ? await offerLinks(course, people)
      : {};

    let sent = 0;
    let failed = 0;
    const problems = [];

    // Who did not get it, by id rather than by name. A sentence of
    // text cannot be matched back to a person; this can, which is what
    // lets the portal offer a resend beside the right name.
    const failedIds = [];

    // Somebody with no address at all is not a send that can be tried,
    // so they come out of the list before we start.
    const sendable = [];
    for (const p of people) {
      if (!p.email) {
        failed++;
        failedIds.push(String(p.id));
        problems.push(`${p.first_name} ${p.last_name}: no email address`);
      } else {
        sendable.push(p);
      }
    }

    for (let i = 0; i < sendable.length; i += CHUNK_SIZE) {
      const chunk = sendable.slice(i, i + CHUNK_SIZE);

      const results = await Promise.all(
        chunk.map(async (p) => {
          // Greet each person by name, whatever the body says.
          const offerUrl = offers[p.id] || null;
          const text = withOffer(personalise(email.body, p), offerUrl);
          const result = await sendEmail({
            to: p.email,
            sender,
            subject,
            text,
            brand,
            offerUrl,
            rich: email.kind === "followup",
          });
          return { person: p, result };
        })
      );

      for (const { person, result } of results) {
        if (result.ok) {
          sent++;
        } else {
          failed++;
          failedIds.push(String(person.id));
          problems.push(`${person.first_name} ${person.last_name}: ${result.error}`);
        }
      }

      if (i + CHUNK_SIZE < sendable.length) await sleep(CHUNK_GAP_MS);
    }

    // ---------- a resend to one person ----------
    // The course email itself is already sent and stays that way. All
    // that changes is whether this person is still owed it.
    if (resendTo) {
      const outstanding = (email.failed_registration_ids || []).map(String);
      const remaining = sent
        ? outstanding.filter((id) => id !== String(resendTo))
        : outstanding;

      await supabase.from("course_emails").update({
        failed_registration_ids: remaining,
        send_error: remaining.length
          ? `${remaining.length} still to reach after resending`
          : null,
        updated_at: new Date().toISOString(),
      }).eq("id", email.id);

      return json({
        ok: true, sent, failed, problems,
        sentAs: sender.from,
        resend: true,
        remainingFailed: remaining.length,
      });
    }

    // ---------- the ordinary send ----------
    await supabase.from("course_emails").update({
      status: failed && !sent ? "failed" : "sent",
      sent_at: new Date().toISOString(),
      sent_by: staff.id,
      send_error: problems.length ? problems.join("; ") : null,
      failed_registration_ids: failedIds,
      updated_at: new Date().toISOString(),
    }).eq("id", email.id);

    if (email.kind === "precourse") {
      await officeSummary(course, staff, sender, sent, failed, problems);
    }

    return json({ ok: true, sent, failed, problems, sentAs: sender.from });
  } catch (err) {
    console.error("course-email-send failed:", err);
    return json({ error: err.message || "Something went wrong" }, 500);
  }
};

// ---------------------------------------------------------------
// a test to the coach alone
// ---------------------------------------------------------------

// The follow-up exactly as attendees will get it — same service, same
// sender, same design and logo — but only to the coach who asked, and
// nothing is recorded as sent. The offer button opens a preview of the
// offer page, which cannot take a payment.
async function sendTestToSelf(staff, { courseId, subject, body }) {
  if (!courseId || !String(body || "").trim()) return json({ error: "There is nothing to send." }, 400);
  if (!staff.email) return json({ error: "Your staff profile has no email address." }, 409);
  if (!(await isLeadOrAdmin(staff, courseId))) {
    return json({ error: "Only the lead coach can send the follow-up" }, 403);
  }

  const { data: course } = await supabase
    .from("courses").select("id, brand, type, level, title").eq("id", courseId).single();
  if (!course) return json({ error: "Course not found" }, 404);

  if (offerCourse(course) && !OFFER_MARK.test(body)) {
    return json({ error: "The 50% offer button is missing from the email. Put it back and send again." }, 409);
  }

  const brand = BRAND_LOGO[String(course.brand || "").toLowerCase()] || null;
  const b = String(course.brand || "").toLowerCase();
  const level = String(course.level == null ? "" : course.level).replace(/\D/g, "");
  const site = (process.env.SITE_URL || "https://birdboxcoaching.com").replace(/\/+$/, "");
  const offerUrl = OFFER_MARK.test(body) && course.type === "live_seminar" && OFFER_COURSES.has(`${b}:${level}`)
    ? `${site}/offer/?preview=${b}-${level}`
    : null;

  const first = String(staff.full_name || "").split(" ")[0];
  const text = withOffer(personalise(body, { first_name: first }), offerUrl);
  const result = await sendEmail({
    to: staff.email,
    sender: senderFor(staff),
    subject: "[TEST] " + (String(subject || "").trim() || course.title),
    text,
    brand,
    offerUrl,
    rich: true,
    copyOffice: false,
  });

  if (!result.ok) return json({ error: `The test was not sent: ${result.error}` }, 502);
  return json({ ok: true, sentTo: staff.email });
}

// ---------------------------------------------------------------
// who is asking
// ---------------------------------------------------------------
async function requireStaff(req) {
  const auth = req.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!token) return null;

  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) return null;

  const { data: staff } = await supabase
    .from("staff")
    .select("id, full_name, email, role, active")
    .eq("id", data.user.id)
    .maybeSingle();

  if (!staff || !staff.active) return null;
  return staff;
}

async function isLeadOrAdmin(staff, courseId) {
  if (staff.role === "admin") return true;
  const { data } = await supabase
    .from("course_staff")
    .select("role")
    .eq("course_id", courseId)
    .eq("staff_id", staff.id)
    .maybeSingle();
  return data?.role === "lead_coach";
}

export function senderFor(staff) {
  const email = (staff.email || "").trim().toLowerCase();
  const domain = email.split("@")[1] || "";
  const verified = VERIFIED_DOMAINS.includes(domain);

  return {
    from: verified
      ? `${staff.full_name} <${email}>`
      : `${staff.full_name} (BirdBox Coaching) <${FALLBACK_FROM}>`,
    replyTo: email || OFFICE,
  };
}

// The body is written once with {{first_name}} where the greeting
// goes, so one draft still reads personally to each participant. On a
// host email the same fields carry the host's own name.
function personalise(body, person) {
  return String(body)
    .replace(/\{\{\s*first_name\s*\}\}/gi, person.first_name || "there")
    .replace(/\{\{\s*last_name\s*\}\}/gi, person.last_name || "")
    .replace(/\{\{\s*full_name\s*\}\}/gi,
      [person.first_name, person.last_name].filter(Boolean).join(" "));
}

// ---------------------------------------------------------------
// the seminar offer
// ---------------------------------------------------------------

// Where the follow-up's fixed section wants the button.
const OFFER_MARK = /\{\{\s*offer_button\s*\}\}/i;
const OFFER_LABEL = "Claim my 50% place";

// Live seminars whose online course is sold at the seminar rate:
// the same brand and level. TCC Level 1 gets TCC Level 1 Online, TGC
// Level 1 gets TGC Level 1 Online.
const OFFER_COURSES = new Set(["tcc:1", "tgc:1"]);

function offerCourse(course) {
  const brand = String(course.brand || "").toLowerCase();
  const level = String(course.level == null ? "" : course.level).replace(/\D/g, "");
  return course.type === "live_seminar" && OFFER_COURSES.has(`${brand}:${level}`);
}

// One link per attendee, kept for good: sending the follow-up again
// reuses it rather than making a second.
async function offerLinks(course, people) {
  const brand = String(course.brand || "").toLowerCase();
  const level = String(course.level == null ? "" : course.level).replace(/\D/g, "");
  if (course.type !== "live_seminar" || !OFFER_COURSES.has(`${brand}:${level}`)) return {};

  const attended = people.filter((p) => p.attended === true);
  if (!attended.length) return {};

  const ids = attended.map((p) => p.id);
  const { data: existing } = await supabase
    .from("online_offers").select("registration_id, token").in("registration_id", ids);
  const byReg = Object.fromEntries((existing || []).map((o) => [o.registration_id, o.token]));

  const fresh = attended
    .filter((p) => !byReg[p.id])
    .map((p) => ({
      token: randomBytes(18).toString("base64url"),
      registration_id: p.id,
      course_id: course.id,
      brand,
      level,
    }));
  if (fresh.length) {
    const { error } = await supabase.from("online_offers")
      .upsert(fresh, { onConflict: "registration_id", ignoreDuplicates: true });
    if (error) console.error("Could not make offer links:", error.message);
    const { data: again } = await supabase
      .from("online_offers").select("registration_id, token").in("registration_id", ids);
    for (const o of again || []) byReg[o.registration_id] = o.token;
  }

  const site = (process.env.SITE_URL || "https://birdboxcoaching.com").replace(/\/+$/, "");
  const out = {};
  for (const [reg, token] of Object.entries(byReg)) out[reg] = `${site}/offer/?t=${token}`;
  return out;
}

// The plain-text version gets the link written out. Anybody without
// a link (not ticked as attended) loses the button line altogether.
// A coach's own button, added in the portal as a line of its own:
//   [[ BUTTON: Register for Level 2 | https://birdboxcoaching.com/... ]]
// Drawn as a brand-coloured button; the plain-text version gets
// "Register for Level 2: https://…". Only https links.
const COACH_BUTTON = /^\[\[\s*BUTTON:\s*(.+?)\s*\|\s*(https:\/\/[^\s\]]+)\s*\]\]$/i;

function plainButtons(text) {
  return String(text).split("\n").map((l) => {
    const m = l.trim().match(COACH_BUTTON);
    return m ? `${m[1]}: ${m[2]}` : l;
  }).join("\n");
}

export function withOffer(text, url) {
  return String(text).replace(new RegExp(OFFER_MARK.source + "\\n?", "gi"),
    url ? `${OFFER_LABEL}: ${url}\n` : "");
}

// ---------------------------------------------------------------
// email
// ---------------------------------------------------------------

// A paragraph written all in capitals is a section heading.
function isHeading(p) {
  return p.length <= 80 && !/\n/.test(p) && /[A-Z]/.test(p) && p === p.toUpperCase();
}

// Mail apps are hard on email design. The Gmail app drops CSS
// background shorthands, so every coloured area here is set twice —
// a bgcolor attribute and a background-color — and the button is a
// coloured table cell rather than a styled link. The design is light
// with dark text: in dark mode Gmail and Apple Mail flip it cleanly,
// whereas a dark design came out as pale text on white when Gmail
// dropped its background.
//
// The logo is attached to the email (cid:logo) rather than loaded from
// the website, because many mail apps hold back remote images.
const C = {
  page: "#f4f3f0", card: "#ffffff", line: "#e0ddd7", text: "#16181b",
  muted: "#6c7178", box: "#f4f3f0", bar: "#0d0e10",
};

function template(text, brand, offerUrl, rich = false, inlineLogo = false) {
  const buttonLine = offerUrl ? `${OFFER_LABEL}: ${offerUrl}` : null;
  const accent = (brand && brand.accent) || "#1f6fa8";
  const font = "font-family:Helvetica,Arial,sans-serif";
  const paras = String(text)
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const own = p.match(COACH_BUTTON);
      if (own) {
        return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr>
          <td bgcolor="${accent}" style="background-color:${accent};border-radius:5px">
            <a href="${escapeHtml(own[2])}" target="_blank"
               style="display:block;padding:14px 28px;color:#ffffff;text-decoration:none;
                      font-weight:bold;font-size:16px;${font}"><span style="color:#ffffff">${
              escapeHtml(own[1])} &rarr;</span></a>
          </td></tr></table>`;
      }
      if (p === buttonLine) {
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
                 style="margin:8px 0 24px"><tr>
          <td width="4" bgcolor="${accent}" style="background-color:${accent};width:4px">&nbsp;</td>
          <td bgcolor="${C.box}" style="background-color:${C.box};padding:20px 22px;${font}">
            <p style="margin:0 0 4px;font-size:12px;letter-spacing:2px;text-transform:uppercase;
                      font-weight:bold;color:${accent}">Seminar attendee rate</p>
            <p style="margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:bold;color:${C.text}">50% off the online course</p>
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td bgcolor="${accent}" style="background-color:${accent};border-radius:5px">
                <a href="${escapeHtml(offerUrl)}" target="_blank"
                   style="display:block;padding:14px 28px;color:#ffffff;text-decoration:none;
                          font-weight:bold;font-size:16px;${font}"><span style="color:#ffffff">${
                  escapeHtml(OFFER_LABEL)} &rarr;</span></a>
              </td>
            </tr></table>
            <p style="margin:12px 0 0;font-size:13px;line-height:1.5;color:${C.muted}">Pay in full, or spread it over 2&ndash;6 monthly payments.</p>
          </td>
        </tr></table>`;
      }
      if (rich && isHeading(p)) {
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
                 style="margin:28px 0 12px"><tr>
          <td style="border-top:1px solid ${C.line};padding-top:22px;${font};font-size:13px;
                     letter-spacing:2px;font-weight:bold;color:${accent}">${escapeHtml(p)}</td>
        </tr></table>`;
      }
      return `<p style="margin:0 0 16px;font-size:16px;line-height:1.65;color:${C.text}">${
        escapeHtml(p).replace(/\n/g, "<br>")}</p>`;
    })
    .join("");

  // The brand logo sits on its own white band under the black bar.
  const src = brand ? (inlineLogo ? "cid:logo" : `${SITE_URL}/brand/${brand.file}`) : "";
  const logoBand = brand
    ? `<tr><td bgcolor="#ffffff" style="background-color:#ffffff;padding:18px 28px 14px;border-bottom:1px solid ${C.line}">
          <img src="${src}" alt="${escapeHtml(brand.alt)}" height="44"
               style="height:44px;width:auto;display:block;border:0">
        </td></tr>`
    : "";

  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background-color:${C.page}" bgcolor="${C.page}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
         bgcolor="${C.page}" style="background-color:${C.page}">
    <tr><td align="center" style="padding:32px 16px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
             bgcolor="${C.card}" style="max-width:600px;background-color:${C.card};border:1px solid ${C.line}">
        <tr><td bgcolor="${C.bar}" style="background-color:${C.bar};padding:14px 28px">
          <span style="font-size:11px;letter-spacing:3px;text-transform:uppercase;color:#9aa1a9;${font}">BirdBox Coaching</span>
        </td></tr>
        ${logoBand}
        <tr><td bgcolor="${C.card}" style="background-color:${C.card};padding:28px;${font}">${paras}</td></tr>
        <tr><td bgcolor="${C.card}" style="background-color:${C.card};padding:18px 28px;border-top:1px solid ${C.line};
                       ${font};font-size:12px;line-height:1.6;color:${C.muted}">
          BirdBox Coaching Limited · 19 Baggot Street Lower, Dublin 2, D02 X658, Ireland
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// Turn whatever Resend said into something a coach reading the summary
// email can act on. The raw body is still written to the log.
function describeFailure(status, detail) {
  let message = "";
  try {
    const parsed = JSON.parse(detail);
    message = parsed?.message || parsed?.error?.message || "";
  } catch {
    message = "";
  }

  if (status === 429) return "still rate limited after retrying";
  if (status === 422) return message || "the address was not accepted";
  if (status === 403) return message || "Resend refused the send";
  if (status === 401) return "the Resend key was not accepted";
  return message || `rejected (HTTP ${status})`;
}

// Bundled with the function (netlify.toml included_files). Read once.
const logoCache = {};
async function logoAttachment(file) {
  if (!(file in logoCache)) {
    try {
      const buf = await readFile(`brand/email/${file}`);
      logoCache[file] = { filename: file, content: buf.toString("base64"), content_id: "logo" };
    } catch (err) {
      console.error("Could not read logo", file, err.message);
      logoCache[file] = null;
    }
  }
  return logoCache[file];
}

// html: an email already laid out by the caller (the CoachRx move email,
// 7 Nov 2026), sent as it is instead of the course template
// A seminar can have a second host contact; they get every host email.
export function secondHost(course) {
  const a = String(course.host2_email || "").trim();
  return a.includes("@") && a.toLowerCase() !== String(course.host_email || "").trim().toLowerCase() ? [a] : [];
}

export async function sendEmail({ to, sender, subject, text, html = null, brand, offerUrl = null, rich = false, copyOffice = true, cc = [] }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.warn("No Resend key; not sending to", to);
    return { ok: false, error: "no Resend key is configured" };
  }

  // The follow-up carries its logo as an attachment shown inline, so
  // it appears even where the mail app holds back remote images.
  const logo = rich && brand ? await logoAttachment(brand.file) : null;

  const payload = JSON.stringify({
    from: sender.from,
    to: [to],
    ...(copyOffice || cc.length ? { cc: [...(copyOffice ? [OFFICE] : []), ...cc] } : {}),
    reply_to: sender.replyTo,
    subject,
    text: plainButtons(text),
    html: html || template(text, brand, offerUrl, rich, !!logo),
    ...(logo ? { attachments: [logo] } : {}),
  });

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: payload,
      });

      if (res.ok) return { ok: true };

      const detail = await res.text();

      // Rate limited. Wait as long as Resend asks, or a little longer
      // each go, and try again — the message is fine, we were just
      // too quick.
      if (res.status === 429 && attempt < MAX_RETRIES) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : 1000 * (attempt + 1);
        console.warn(`Rate limited sending to ${to}; waiting ${wait}ms and retrying`);
        await sleep(wait);
        continue;
      }

      console.error("Resend rejected", to, res.status, detail);
      return { ok: false, error: describeFailure(res.status, detail) };
    } catch (err) {
      if (attempt < MAX_RETRIES) {
        console.warn("Send to", to, "failed, retrying:", err.message);
        await sleep(1000 * (attempt + 1));
        continue;
      }
      console.error("Could not send to", to, err.message);
      return { ok: false, error: err.message || "the connection failed" };
    }
  }

  return { ok: false, error: "still rate limited after retrying" };
}

async function officeSummary(course, staff, sender, sent, failed, problems) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return;
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `BirdBox <${FALLBACK_FROM}>`,
        to: [OFFICE],
        subject: `[BirdBox] Pre-course email sent: ${course.title}`,
        text:
          `${staff.full_name} sent the pre-course email for ${course.title}.\n\n` +
          `Sent as: ${sender.from}\nSent: ${sent}\nFailed: ${failed}\n` +
          (problems.length
            ? "\nNEEDS ATTENTION:\n" + problems.map((p) => "  " + p).join("\n") +
              "\n\nThe coach can resend to these people from the course in the portal."
            : ""),
      }),
    });
  } catch (err) {
    console.error("Could not send office summary:", err.message);
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default watch("course-email-send", __watched);
