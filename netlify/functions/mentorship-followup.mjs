// netlify/functions/mentorship-followup.mjs
//
// Nobody gets lost (Nathan, 2 Dec 2026). Someone who fills in the
// BirdBox Mentorship form but leaves at the Stripe card page has their
// details saved, but no card and no email to the office. Every hour this
// emails info@ about anyone whose form was last touched 1 to 2 hours ago
// and still has no card saved, with their details, so the office can
// follow up. Each person is in exactly one hourly window, so one email
// each. Nothing is sent to the person.
//
// Finished applications are already emailed to info@ by the Stripe
// webhook (netlify/lib/mentorship-apply.mjs) and appear on New mentees.
//
// It also keeps the steps after that moving (Nathan, 2 Dec 2026), see
// netlify/lib/mentorship-flow.mjs:
//   - a mentor who hasn't accepted or turned someone down within 48 hours
//     is reminded, and info@ is told (again every 48 hours)
//   - a mentee who hasn't booked within 3 days of being accepted gets a
//     nudge with the booking button, and info@ is told (again every 3 days)
//   - a time held for a payment that wasn't finished within 2 hours is
//     let go, and the unpaid invoice is voided
//   - the day before a discovery call, the mentee and the mentor are
//     reminded

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, sendMail, OFFICE } from "../lib/directory.mjs";
import { stripe } from "../lib/mentorship-apply.mjs";
import { learnStartLink } from "./learnworlds.mjs";
import { mentorById, releaseHold, when, inviteFor, SITE, MIN_OPEN, fetchTranscript, sendToMentee } from "../lib/mentorship-flow.mjs";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const __watched = async () => {
  const now = Date.now();
  const { data, error } = await db.from("mentor_applications")
    .select("id, email, first_name, last_name, phone, country, tz, answers, updated_at")
    .eq("status", "pending_card")
    .gte("updated_at", new Date(now - 2 * 3600000).toISOString())
    .lt("updated_at", new Date(now - 3600000).toISOString());
  if (error) throw error;
  for (const a of data || []) {
    const x = a.answers || {};
    const lines = [
      `${a.first_name} ${a.last_name} started pre-registering for BirdBox Mentorship but didn't save a card on the Stripe page, so their place isn't held and they aren't on New mentees.`,
      `Email: ${a.email}${a.phone ? " · Phone / WhatsApp: " + a.phone : ""}`,
      `Country: ${a.country || "-"} · time zone ${a.tz || "-"}`,
      `Role: ${x.role || "-"} · coaching ${x.years || "-"} years${x.gym ? " · " + x.gym : ""}`,
      `Help with: ${(x.help || []).join(", ") || "-"}`,
      x.why ? `In their words: "${x.why}"` : "",
      `If they say they did save a card, check Stripe: the card may be saved but our site missed it.`,
      `They can finish at https://birdboxcoaching.com/mentorship/apply/ with the same email (it picks up where they left off).`,
    ].filter(Boolean);
    await sendMail({ to: OFFICE, subject: `Mentorship form not finished: ${a.first_name} ${a.last_name}`,
      text: lines.join("\n\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join(""),
      onceKey: `ma-unfinished-${a.id}-${a.updated_at}` });
  }
  const moved = await keepMoving(now);
  return new Response(`checked, ${(data || []).length} unfinished, ${moved}`);
};
const nameOf = (a) => `${a.first_name || ""} ${a.last_name || ""}`.trim() || a.email;
const mail = (to, subject, lines, extra = {}) => sendMail({ to, subject, text: lines.join("\n\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join(""), ...extra });
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const DAY = 86400000;

async function keepMoving(now) {
  let n = { mentor: 0, mentee: 0, released: 0, dayBefore: 0 };

  // 1. Mentor hasn't answered in 48 hours.
  const { data: waiting } = await db.from("mentor_applications").select("*").eq("status", "allocated").lt("allocated_at", ago(2 * DAY));
  for (const a of waiting || []) {
    if (a.reminded_at && Date.parse(a.reminded_at) > now - 2 * DAY) continue;
    const m = await mentorById(a.mentor_id);
    if (!m) continue;
    const days = Math.floor((now - Date.parse(a.allocated_at)) / DAY);
    if (m.email) await mail(m.email, `Reminder: ${nameOf(a)} is waiting for you`, [
      `Hi ${m.name.split(" ")[0]},`,
      `${nameOf(a)} was allocated to you ${days} days ago for BirdBox Mentorship and is still waiting. Please accept them, or let us know you can't, in the mentor portal under New mentees.`,
      `To accept you need at least ${MIN_OPEN} open discovery-call times in the next 2 weeks.`,
      `Mentor portal: ${SITE}/portal/mentor/#new`, `BirdBox Coaching`]);
    await mail(OFFICE, `Waiting ${days} days for ${m.name} to answer: ${nameOf(a)}`, [
      `${m.name} hasn't accepted or turned down ${nameOf(a)} (${a.email}), allocated ${days} days ago. They've been reminded.`,
      `You can accept for them, or allocate someone else, on New mentees: ${SITE}/portal/mentor/#a-allocate`]);
    await db.from("mentor_applications").update({ reminded_at: new Date(now).toISOString() }).eq("id", a.id);
    n.mentor++;
  }

  // 2. Mentee hasn't booked within 3 days of being accepted.
  const { data: unbooked } = await db.from("mentor_applications").select("*").eq("status", "call_offered").lt("mentor_replied_at", ago(3 * DAY));
  for (const a of unbooked || []) {
    if (a.reminded_at && Date.parse(a.reminded_at) > now - 3 * DAY) continue;
    const m = await mentorById(a.mentor_id);
    const link = learnStartLink(a.email, 30);
    await sendToMentee(a, (L) => ({ to: a.email, subject: "Book your BirdBox Mentorship discovery call",
      text: [`Hi ${a.first_name || "there"},`, `A reminder to book your discovery call with ${m?.name || "your mentor"}. Pick a time that suits you in your BirdBox account, under Mentorship.`, `Book my discovery call: ${link}`, `Any questions, just reply to this email.`, `BirdBox Coaching`].join("\n\n"),
      html: `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#16181b;max-width:560px"><p>Hi ${esc(a.first_name || "there")},</p><p>A reminder to book your discovery call with <b>${esc(m?.name || "your mentor")}</b>. Pick a time that suits you in your BirdBox account, under Mentorship.</p><p><a href="${esc(link)}" style="display:inline-block;background:#2f7fd0;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:7px">Book my discovery call</a></p><p>Any questions, just reply to this email.</p><p>BirdBox Coaching</p></div>` }));
    const days = Math.floor((now - Date.parse(a.mentor_replied_at)) / DAY);
    await mail(OFFICE, `Not booked after ${days} days: ${nameOf(a)}`, [
      `${nameOf(a)} (${a.email}${a.phone ? ", " + a.phone : ""}) was accepted by ${m?.name || "their mentor"} ${days} days ago and hasn't booked their discovery call. They've been sent a reminder.`]);
    await db.from("mentor_applications").update({ reminded_at: new Date(now).toISOString() }).eq("id", a.id);
    n.mentee++;
  }

  // 3. A held time whose payment wasn't finished within 2 hours.
  const { data: held } = await db.from("mentor_applications").select("id, booking_id, status").eq("status", "call_offered").not("booking_id", "is", null);
  for (const a of held || []) {
    const { data: b } = await db.from("mentor_bookings").select("id, created_at, status").eq("id", a.booking_id).maybeSingle();
    if (!b || Date.parse(b.created_at) > now - 2 * 3600000) continue;
    try {
      const found = await stripe.invoices.search({ query: `metadata['booking_id']:'${b.id}'` });
      for (const inv of found.data || []) if (inv.status === "open") await stripe.invoices.voidInvoice(inv.id);
    } catch (err) { console.error("mentorship-followup void", err.message); }
    await releaseHold(a);
    n.released++;
  }

  // 4. The day before the discovery call.
  const { data: soon } = await db.from("mentor_bookings").select("*").eq("status", "booked").not("application_id", "is", null)
    .gte("starts_at", new Date(now + 23 * 3600000).toISOString()).lt("starts_at", new Date(now + 24 * 3600000).toISOString());
  for (const b of soon || []) {
    const { data: a } = await db.from("mentor_applications").select("*").eq("id", b.application_id).maybeSingle();
    if (!a || a.status !== "call_booked") continue;
    const m = await mentorById(b.mentor_id);
    if (!m) continue;
    const invite = inviteFor({ booking: b, mentor: m, mentee: { name: nameOf(a), email: a.email } });
    await sendToMentee(a, (L) => {
      const lines = [`Hi ${a.first_name || "there"},`, `A reminder that your BirdBox Mentorship discovery call with ${m.name} is ${when(b.starts_at, a.tz, L)}. To join, open your BirdBox account, Mentorship tab, from 15 minutes before: ${learnStartLink(a.email, 7)}`, `Have a think beforehand about where you are as a coach now, what you'd like to be able to do in 6 months, and what gets in the way.`, `BirdBox Coaching`];
      return { to: a.email, subject: `Tomorrow: your discovery call with ${m.name}`, text: lines.join("\n\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join(""), attachments: invite, keep: [m.name] };
    }, { onceKey: `ma-daybefore-${b.id}-mentee` });
    if (m.email) await mail(m.email, `Tomorrow: discovery call with ${nameOf(a)}`, [`Hi ${m.name.split(" ")[0]},`, `A reminder that your discovery call with ${nameOf(a)} is ${when(b.starts_at, m.tz)}. Press Start call on the call in the mentor portal and choose the call's language, so the transcript comes out right.`, `Their answers are on New mentees in the mentor portal: ${SITE}/portal/mentor/#new`, `BirdBox Coaching`], { attachments: invite, onceKey: `ma-daybefore-${b.id}-mentor` });
    n.dayBefore++;
  }
  // 5. Transcripts Whereby said were ready but the webhook couldn't fetch in time.
  const { data: waitingText } = await db.from("mentor_bookings").select("id").not("transcription_id", "is", null).is("transcript", null).limit(10);
  for (const b of waitingText || []) { try { if (await fetchTranscript(b.id, 8000)) n.transcripts = (n.transcripts || 0) + 1; } catch (err) { console.error("mentorship-followup transcript", err.message); } }
  return JSON.stringify(n);
}

export default watch("mentorship-followup", __watched);
export const config = { schedule: "17 * * * *" };
