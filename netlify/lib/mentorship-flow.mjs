// netlify/lib/mentorship-flow.mjs
//
// BirdBox Mentorship, from allocation to a booked discovery call
// (Nathan, 2 Dec 2026):
//
//   applied      → an admin allocates a mentor (New mentees board)
//   allocated    → the mentor accepts in the portal, only with at least
//                  MIN_OPEN open discovery-call times in the next 14 days,
//                  or says they can't take them (back to applied)
//   call_offered → the mentee picks a time in BirdBox Learn and the €150
//                  is charged to the card they saved, on a Stripe invoice
//   call_booked  → everyone is emailed, with a calendar invite
//
// Used by mentor-applications.mjs (portal), learn-mentorship.mjs (Learn),
// the Stripe webhook and mentorship-followup.mjs (hourly reminders).

import { db, sendMail, OFFICE } from "./directory.mjs";
import { stripe, viesCheck, taxIdFor } from "./mentorship-apply.mjs";
import { learnStartLink } from "../functions/learnworlds.mjs";
import { openSlots, clashes, DEFAULT_SETTINGS } from "../../portal/mentor/slots.js";

export const MIN_OPEN = 3;             // open times a mentor needs before accepting
export const CALL_FEE_CENTS = 15000;   // €150, VAT included (reverse charge: no VAT)
export const CALL_KIND = "mentorship-call";
export const SITE = "https://birdboxcoaching.com";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const first = (name) => String(name || "").split(" ")[0] || "there";

// ---------- open times ----------

export async function settingsFor(id) {
  const { data } = await db.from("mentor_settings").select("*").eq("staff_id", id).maybeSingle();
  return { ...DEFAULT_SETTINGS, ...(data || {}) };
}

// The mentor's open discovery-call times for the next `days` days.
export async function openingSlots(mentorId, days = 21) {
  const settings = await settingsFor(mentorId);
  const today = new Date().toISOString().slice(0, 10);
  const [avail, off, books] = await Promise.all([
    db.from("mentor_availability").select("weekday, start_min, end_min").eq("staff_id", mentorId),
    db.from("mentor_time_off").select("starts_on, ends_on").eq("staff_id", mentorId).gte("ends_on", today),
    db.from("mentor_bookings").select("starts_at, ends_at, status").eq("mentor_id", mentorId).eq("status", "booked")
      .gte("ends_at", new Date().toISOString()).lt("starts_at", new Date(Date.now() + (days + 2) * 86400000).toISOString()),
  ]);
  for (const r of [avail, off, books]) if (r.error) throw r.error;
  const slots = openSlots({ settings, availability: avail.data || [], timeOff: off.data || [], bookings: books.data || [], kind: "opening", days });
  return { settings, slots: slots.map((s) => ({ starts_at: s.starts_at, ends_at: s.ends_at })) };
}

// ---------- dates ----------

export function when(iso, tz) {
  const d = new Date(iso);
  const opt = (o) => d.toLocaleString("en-GB", { timeZone: tz || "Europe/Dublin", ...o });
  return `${opt({ weekday: "long", day: "numeric", month: "long" })} at ${opt({ hour: "2-digit", minute: "2-digit", hour12: false })} (${(tz || "Europe/Dublin").replace(/_/g, " ")})`;
}

// ---------- calendar invite ----------

const icsDate = (iso) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const fold = (line) => { const out = []; let l = line; while (l.length > 74) { out.push(l.slice(0, 74)); l = " " + l.slice(74); } out.push(l); return out.join("\r\n"); };

export function inviteFor({ booking, mentor, mentee, cancel = false, sequence = null }) {
  const lines = [
    "BEGIN:VCALENDAR", "PRODID:-//BirdBox Coaching//Mentorship//EN", "VERSION:2.0", "CALSCALE:GREGORIAN",
    `METHOD:${cancel ? "CANCEL" : "REQUEST"}`,
    "BEGIN:VEVENT",
    `UID:${booking.id}@birdboxcoaching.com`,
    `DTSTAMP:${icsDate(new Date().toISOString())}`,
    `DTSTART:${icsDate(booking.starts_at)}`,
    `DTEND:${icsDate(booking.ends_at)}`,
    `SUMMARY:${icsText(`BirdBox Mentorship discovery call: ${mentee.name} with ${mentor.name}`)}`,
    `DESCRIPTION:${icsText("Your BirdBox Mentorship discovery call. Mentee: join from your BirdBox account, Mentorship tab, from 15 minutes before: " + SITE + "/learn/#mentorship . Mentor: press Start call in the mentor portal and choose the call language: " + SITE + "/portal/mentor/#calendar . Questions: info@birdboxcoaching.com")}`,
    `LOCATION:${SITE}/learn/#mentorship`,
    `ORGANIZER;CN=BirdBox Coaching:mailto:${OFFICE}`,
    `ATTENDEE;CN=${icsText(mentor.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:${mentor.email}`,
    `ATTENDEE;CN=${icsText(mentee.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${mentee.email}`,
    // a changed or cancelled call keeps its UID and gets a higher SEQUENCE, so calendars update the event
    `SEQUENCE:${sequence ?? Math.floor(Date.now() / 1000)}`, `STATUS:${cancel ? "CANCELLED" : "CONFIRMED"}`,
    "BEGIN:VALARM", "TRIGGER:-PT30M", "ACTION:DISPLAY", "DESCRIPTION:Discovery call in 30 minutes", "END:VALARM",
    "END:VEVENT", "END:VCALENDAR",
  ];
  const body = lines.map(fold).join("\r\n") + "\r\n";
  return [{ filename: "discovery-call.ics", content: Buffer.from(body).toString("base64"), content_type: `text/calendar; charset=utf-8; method=${cancel ? "CANCEL" : "REQUEST"}` }];
}

// ---------- emails ----------

const shell = (inner) => `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#16181b;max-width:560px">${inner}</div>`;
const button = (href, label) => `<p><a href="${esc(href)}" style="display:inline-block;background:#2f7fd0;color:#fff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:7px">${esc(label)}</a></p>`;
const plain = (lines) => ({ text: lines.join("\n\n"), html: shell(lines.map((l) => `<p>${esc(l)}</p>`).join("")) });

export function answerLines(app) {
  const a = app.answers || {};
  return [
    `Where: ${app.country || "-"} · their time zone ${app.tz || "-"}`,
    `Role: ${a.role || "-"} · coaching ${a.years || "-"} years${a.gym ? " · " + a.gym : ""}`,
    `Wants help with: ${(a.help || []).join(", ") || "-"}`,
    a.why ? `In their words: "${a.why}"` : "",
    a.quals ? `Qualifications: ${a.quals}` : "",
    `Best times for calls: ${(a.times || []).join(", ") || "-"}`,
  ].filter(Boolean);
}
const nameOf = (app) => `${app.first_name || ""} ${app.last_name || ""}`.trim() || app.email;

// 1. Allocated: to the mentor, who must accept in the portal.
export function allocatedEmail(app, mentor) {
  const m = plain([
    `Hi ${first(mentor.name)},`,
    `${nameOf(app)} has been allocated to you for BirdBox Mentorship, starting Monday 4 January 2027. Please accept them, or let us know you can't, in the mentor portal under New mentees.`,
    `To accept, you need at least ${MIN_OPEN} open times for a discovery call in the next 2 weeks, so set your availability first if you haven't.`,
    ...answerLines(app),
    `Mentor portal: ${SITE}/portal/mentor/#new`,
    `BirdBox Coaching`,
  ]);
  return { to: mentor.email, subject: `New mentee waiting for you: ${nameOf(app)}`, ...m };
}

// 2. Accepted: to the mentee, with the booking button.
export function acceptedEmail(app, mentor) {
  const link = learnStartLink(app.email, 30);
  const mf = first(mentor.name), who = first(app.first_name);
  const text = [
    `Hi ${who},`,
    `Good news: your mentor for BirdBox Mentorship is ${mentor.name}.`,
    `Your first step is your discovery call (60 to 90 minutes). Pick a time that suits you from ${mf}'s diary in your BirdBox account, under Mentorship. Times are shown in your time zone. The €150 fee is taken from the card you saved when you book.`,
    `Book my discovery call: ${link}`,
    `Your mentorship starts on Monday 4 January 2027. Any questions, just reply to this email.`,
    `BirdBox Coaching`,
  ].join("\n\n");
  const html = shell(`<p>Hi ${esc(who)},</p>
    <p>Good news: your mentor for BirdBox Mentorship is <b>${esc(mentor.name)}</b>.</p>
    <p>Your first step is your discovery call (60 to 90 minutes). Pick a time that suits you from ${esc(mf)}'s diary in your BirdBox account, under Mentorship. Times are shown in your time zone. The €150 fee is taken from the card you saved when you book.</p>
    ${button(link, "Book my discovery call")}
    <p>Your mentorship starts on <b>Monday 4 January 2027</b>. Any questions, just reply to this email.</p><p>BirdBox Coaching</p>`);
  return { to: app.email, subject: `Meet your BirdBox mentor: ${mentor.name}`, text, html };
}

// 3. Mentor can't take them: to the office.
export function cantTakeEmail(app, mentor, reason) {
  return { to: OFFICE, subject: `Mentor can't take ${nameOf(app)}`, ...plain([
    `${mentor.name} can't take ${nameOf(app)} (${app.email}) for BirdBox Mentorship.`,
    `Reason: ${reason || "none given"}`,
    `They're back under "Needs a mentor" on New mentees. Nothing was sent to ${first(app.first_name)}.`,
  ]) };
}

// 4. Booked: mentee, mentor and office.
export function bookedEmails({ app, mentor, booking, invoiceUrl }) {
  const mentee = { name: nameOf(app), email: app.email };
  const invite = inviteFor({ booking, mentor, mentee });
  const link = learnStartLink(app.email, 30);
  const theirTime = when(booking.starts_at, app.tz);
  const mentorTime = when(booking.starts_at, mentor.tz);
  const toMentee = {
    to: app.email, subject: `Discovery call booked: ${theirTime}`, attachments: invite,
    text: [`Hi ${first(app.first_name)},`, `Your BirdBox Mentorship discovery call with ${mentor.name} is booked for ${theirTime}.`,
      `It's in the attached calendar invite. To join, open your BirdBox account, Mentorship tab, from 15 minutes before: a Join button appears as soon as ${first(mentor.name)} opens the call. The call is transcribed (not video recorded), and your Discovery Report goes into your mentorship portfolio.`,
      `€150 has been charged to your saved card.${invoiceUrl ? " Your invoice: " + invoiceUrl : ""}`,
      `Your BirdBox account: ${link}`, `BirdBox Coaching`].join("\n\n"),
    html: shell(`<p>Hi ${esc(first(app.first_name))},</p><p>Your BirdBox Mentorship discovery call with <b>${esc(mentor.name)}</b> is booked for <b>${esc(theirTime)}</b>.</p>
      <p>It's in the attached calendar invite. To join, open your BirdBox account, Mentorship tab, from 15 minutes before: a Join button appears as soon as ${esc(first(mentor.name))} opens the call. The call is transcribed (not video recorded), and your Discovery Report goes into your mentorship portfolio.</p>
      <p>€150 has been charged to your saved card.${invoiceUrl ? ` <a href="${esc(invoiceUrl)}">View your invoice</a>.` : ""}</p>
      ${button(link, "Open my BirdBox account")}<p>BirdBox Coaching</p>`),
  };
  const mentorLines = [`Hi ${first(mentor.name)},`, `${nameOf(app)} has booked their discovery call with you for ${mentorTime}. It's in the attached calendar invite. At the call time, press Start call on the call in the mentor portal and choose the language the call is in, so the transcript comes out right. ${app.first_name || "They"} can join as soon as you do.`,
    `The €150 has been paid.`, ...answerLines(app), `Mentor portal: ${SITE}/portal/mentor/#new`, `BirdBox Coaching`];
  const toMentor = { to: mentor.email, subject: `Discovery call booked: ${nameOf(app)}, ${mentorTime}`, attachments: invite, ...plain(mentorLines) };
  const toOffice = { to: OFFICE, subject: `Discovery call booked: ${nameOf(app)} with ${mentor.name}`, ...plain([
    `${nameOf(app)} (${app.email}) booked their discovery call with ${mentor.name} for ${when(booking.starts_at, "Europe/Dublin")}.`,
    `€150 paid.${invoiceUrl ? " Invoice: " + invoiceUrl : ""}`]) };
  return [toMentee, toMentor, toOffice];
}

// ---------- mentors ----------

export async function mentorById(id) {
  const [{ data: s }, settings] = await Promise.all([
    db.from("staff").select("id, full_name, email").eq("id", id).maybeSingle(),
    settingsFor(id),
  ]);
  return s ? { id: s.id, name: s.full_name, email: s.email, tz: settings.tz } : null;
}

// ---------- the €150 ----------

// VAT on mentorship (Kristine McKenna, 10 Dec 2026): the same as the online
// courses. Private EU customers pay their own country's rate, Ireland pays
// Irish VAT, outside the EU no VAT (no row in vat_rates). An EU business
// outside Ireland with a VAT number the EU register confirms pays no VAT:
// reverse charge, and the invoice says "Tax to be paid on reverse-charge basis".
// The number is checked again before every invoice that leaves VAT off.
export const REVERSE_CHARGE_NOTE = "Tax to be paid on reverse-charge basis";
export async function vatFor(app) {
  if (app.reverse_charge) {
    const id = taxIdFor(app.vat_number, app.country);
    const ok = id?.eu && id.prefix !== "IE" ? await viesCheck(id.prefix, id.number) : false;
    if (ok === true) {
      if (app.vat_checked !== "valid") await db.from("mentor_applications").update({ vat_checked: "valid" }).eq("id", app.id);
      // on the Stripe customer too, so every invoice (the €150 and the subscription's) shows the note
      await stripe.customers.update(app.stripe_customer_id, { tax_exempt: "reverse", invoice_settings: { footer: REVERSE_CHARGE_NOTE } }).catch((e) => console.error("mentorship reverse customer", e.message));
      return { taxRate: null, reverse: true };
    }
    // not confirmed (not valid, or the register isn't answering): VAT is charged, and the office is told
    await stripe.customers.update(app.stripe_customer_id, { tax_exempt: "none", invoice_settings: { footer: "" } }).catch(() => {});
    await sendMail({ to: OFFICE, subject: `Check: VAT number not confirmed for ${nameOf(app)}`, text: `${nameOf(app)} (${app.email}) gave the VAT number ${app.vat_number || "-"} (${app.country}). ${ok === false ? "The EU register says it isn't valid" : "The EU register didn't answer"}, so VAT is being charged on their mentorship invoice instead of the reverse charge.`, onceKey: `ma-vat-${app.id}-${new Date().toISOString().slice(0, 10)}` }).catch(() => {});
  }
  return { taxRate: await vatRateFor(app.country), reverse: false };
}
async function vatRateFor(country) {
  const { data } = await db.from("vat_rates").select("code, stripe_tax_rate_id").eq("code", String(country || "").toUpperCase()).maybeSingle();
  return data?.stripe_tax_rate_id?.startsWith("txr_") ? data.stripe_tax_rate_id : null;
}

// Hold the time and charge the saved card on a Stripe invoice.
// Returns { ok, booking } when paid now, or { pending, payUrl } when the
// bank wants the person to confirm (they finish on Stripe's page and the
// webhook completes the booking), or { error }.
export async function bookDiscoveryCall(app, startsAt) {
  if (app.status !== "call_offered" || !app.mentor_id) return { error: "This call can't be booked right now." };
  if (!app.stripe_customer_id || !app.payment_method_id) return { error: "We couldn't find your saved card. Please reply to your email and we'll sort it." };
  const { settings, slots } = await openingSlots(app.mentor_id, 21);
  const slot = slots.find((s) => s.starts_at === new Date(startsAt).toISOString());
  if (!slot) return { error: "That time has just gone. Please pick another." };

  // a time already held for this person (a payment they didn't finish) is let go first,
  // and its invoice voided so it can't be paid as well
  if (app.booking_id) {
    const r = await releaseHold(app);
    if (r?.paid) return { error: "Your earlier payment has just gone through, so your call is booked. Refresh the page to see it." };
  }

  const startsMs = Date.parse(slot.starts_at), endsMs = Date.parse(slot.ends_at);
  const { data: near } = await db.from("mentor_bookings").select("id, starts_at, ends_at, status").eq("mentor_id", app.mentor_id).eq("status", "booked")
    .gte("starts_at", new Date(startsMs - 4 * 3600000).toISOString()).lte("starts_at", new Date(endsMs + 4 * 3600000).toISOString());
  if (clashes({ startsMs, endsMs, bookings: near || [], bufferMin: settings.buffer_minutes })) return { error: "That time has just gone. Please pick another." };
  const ins = await db.from("mentor_bookings").insert({
    mentor_id: app.mentor_id, application_id: app.id, mentee_name: nameOf(app), mentee_email: app.email, kind: "opening",
    starts_at: slot.starts_at, ends_at: slot.ends_at, record: false, transcribe: true, note: "BirdBox Mentorship discovery call (awaiting payment)",
  }).select("*").single();
  if (ins.error) { if (ins.error.code === "23505") return { error: "That time has just gone. Please pick another." }; throw ins.error; }
  const booking = ins.data;
  if (await lostRace(booking, settings.buffer_minutes)) return { error: "That time has just gone. Please pick another." };
  await db.from("mentor_applications").update({ booking_id: booking.id, updated_at: new Date().toISOString() }).eq("id", app.id);

  const mentor = await mentorById(app.mentor_id);
  const meta = { kind: CALL_KIND, application_id: app.id, booking_id: booking.id };
  try {
    const { taxRate, reverse } = await vatFor(app);
    // €150 is the price with VAT. A Stripe rate that adds VAT on top gets
    // the amount before VAT, worked out so the total is exactly €150.
    let amount = CALL_FEE_CENTS;
    if (taxRate) {
      const tr = await stripe.taxRates.retrieve(taxRate);
      if (!tr.inclusive) {
        const pct = Number(tr.percentage) || 0;
        const base = Math.round(CALL_FEE_CENTS / (1 + pct / 100));
        const tries = [0, 1, -1, 2, -2, 3, -3].map((d) => base + d);
        // exactly €150 if the rate allows it, otherwise a cent under (17% can't make €150.00 exactly)
        amount = tries.find((x) => x + Math.round(x * pct / 100) === CALL_FEE_CENTS)
          ?? tries.filter((x) => x + Math.round(x * pct / 100) < CALL_FEE_CENTS).sort((a, b) => b - a)[0] ?? base;
      }
    }
    const invoice = await stripe.invoices.create({
      customer: app.stripe_customer_id, collection_method: "charge_automatically", auto_advance: false,
      default_payment_method: app.payment_method_id, currency: "eur", metadata: meta,
      description: `BirdBox Mentorship discovery call with ${mentor?.name || "your mentor"}`,
      ...(reverse ? { footer: REVERSE_CHARGE_NOTE } : {}),
    }, { idempotencyKey: `ma-call-inv-${booking.id}` });
    await stripe.invoiceItems.create({
      customer: app.stripe_customer_id, invoice: invoice.id, currency: "eur", amount,
      description: `BirdBox Mentorship discovery call (60 to 90 minutes) with ${mentor?.name || "your mentor"}, ${when(slot.starts_at, app.tz)}`,
      ...(taxRate ? { tax_rates: [taxRate] } : {}), metadata: meta,
    }, { idempotencyKey: `ma-call-item-${booking.id}` });
    const fin = await stripe.invoices.finalizeInvoice(invoice.id);
    if (fin.total > CALL_FEE_CENTS || fin.total < CALL_FEE_CENTS - 1) {
      // never charge anything but €150: stop and tell the office
      await stripe.invoices.voidInvoice(fin.id);
      await sendMail({ to: OFFICE, subject: "Check: discovery call invoice total", text: `The €150 invoice for ${nameOf(app)} came to ${(fin.total / 100).toFixed(2)} EUR, so it was voided and nothing was charged. Check the VAT rate for ${app.country}.` });
      throw new Error("invoice total mismatch");
    }
    let paid;
    try { paid = await stripe.invoices.pay(fin.id, { payment_method: app.payment_method_id }); }
    catch (err) {
      // The bank wants them to confirm (3D Secure): they finish on Stripe's page.
      // A plain decline: void the invoice and say so.
      const again = await stripe.invoices.retrieve(fin.id, { expand: ["payment_intent"] });
      const needsAction = again.payment_intent?.status === "requires_action" || err?.code === "invoice_payment_intent_requires_action" || err?.raw?.code === "authentication_required";
      if (again.status === "open" && again.hosted_invoice_url && needsAction) {
        await db.from("mentor_bookings").update({ note: "BirdBox Mentorship discovery call (waiting for the card to be confirmed)" }).eq("id", booking.id);
        return { pending: true, payUrl: again.hosted_invoice_url };
      }
      if (again.status === "paid") paid = again;
      else { if (again.status === "open") await stripe.invoices.voidInvoice(fin.id).catch(() => {}); throw err; }
    }
    if (paid.status !== "paid") return { pending: true, payUrl: paid.hosted_invoice_url };
    // charged: from here nothing lets the time go
    try { const done = await confirmBooked(paid); return { ok: true, booking: done?.booking || booking }; }
    catch (err) {
      console.error("mentorship confirm after pay", err.message);
      await sendMail({ to: OFFICE, subject: `Check: discovery call paid, confirmation failed`, text: `${nameOf(app)} (${app.email}) paid €150 for their call on ${when(slot.starts_at, "Europe/Dublin")}, but the booking emails failed (${err.message}). The call is held in the mentor's diary. Check the board and email them.` }).catch(() => {});
      return { ok: true, booking };
    }
  } catch (err) {
    console.error("mentorship book", err.message);
    const r = await releaseHold({ ...app, booking_id: booking.id }).catch((e) => { console.error("mentorship release", e.message); return null; });
    if (r?.paid) return { ok: true, booking };
    return { error: err?.raw?.message ? `Your card couldn't be charged: ${err.raw.message}` : "Your card couldn't be charged. Please try again, or reply to your email and we'll help." };
  }
}

// Let go of a held time whose payment wasn't finished.
export async function releaseHold(app) {
  if (!app.booking_id) return;
  for (const inv of await callInvoices(app, app.booking_id)) {
    // paid after all (the webhook may not have landed): book it, never let it go
    if (inv.status === "paid") { await confirmBooked(inv); return { paid: true }; }
    if (inv.status === "open") {
      try { await stripe.invoices.voidInvoice(inv.id); }
      catch (err) { const now = await stripe.invoices.retrieve(inv.id); if (now.status === "paid") { await confirmBooked(now); return { paid: true }; } throw err; }
    }
  }
  await db.from("mentor_bookings").update({ status: "cancelled", cancel_reason: "Payment not finished", cancelled_at: new Date().toISOString() })
    .eq("id", app.booking_id).eq("status", "booked");
  await db.from("mentor_applications").update({ booking_id: null, updated_at: new Date().toISOString() }).eq("id", app.id).eq("status", "call_offered");
}

// The €150 invoices for one held call (newest first). Listed by customer, not
// searched, so a just-made invoice is always found.
export async function callInvoices(app, bookingId) {
  if (!app?.stripe_customer_id || !bookingId) return [];
  const list = await stripe.invoices.list({ customer: app.stripe_customer_id, limit: 20, created: { gte: Math.floor(Date.now() / 1000) - 30 * 86400 } });
  return (list.data || []).filter((i) => i.metadata?.kind === CALL_KIND && i.metadata?.booking_id === bookingId);
}

// Two people inserting overlapping times at the same moment: the later one gives way.
async function lostRace(booking, bufferMin) {
  const s = Date.parse(booking.starts_at), e = Date.parse(booking.ends_at);
  const { data: near } = await db.from("mentor_bookings").select("id, starts_at, ends_at, status, created_at").eq("mentor_id", booking.mentor_id).eq("status", "booked").neq("id", booking.id)
    .gte("starts_at", new Date(s - 4 * 3600000).toISOString()).lte("starts_at", new Date(e + 4 * 3600000).toISOString());
  const earlier = (near || []).filter((x) => x.created_at <= booking.created_at);
  if (!clashes({ startsMs: s, endsMs: e, bookings: earlier, bufferMin })) return false;
  await db.from("mentor_bookings").update({ status: "cancelled", cancel_reason: "Time taken at the same moment", cancelled_at: new Date().toISOString() }).eq("id", booking.id);
  return true;
}

// The €150 invoice is paid (straight away, or later via the webhook).
// Safe to run twice: only the first moves the person to call_booked.
export async function confirmBooked(invoice) {
  const id = invoice.metadata?.application_id, bookingId = invoice.metadata?.booking_id;
  if (!id || !bookingId) return null;
  const pi = typeof invoice.payment_intent === "string" ? invoice.payment_intent : invoice.payment_intent?.id
    || invoice.payments?.data?.[0]?.payment?.payment_intent || null;
  const { data: moved } = await db.from("mentor_applications")
    .update({ status: "call_booked", booking_id: bookingId, payment_intent_id: pi, updated_at: new Date().toISOString() })
    .eq("id", id).eq("status", "call_offered").select("*").maybeSingle();
  const { data: booking } = await db.from("mentor_bookings").select("*").eq("id", bookingId).maybeSingle();
  if (!moved) {
    // Paid, but this person isn't waiting on this call any more (already booked another, or taken off the board).
    const { data: now } = await db.from("mentor_applications").select("*").eq("id", id).maybeSingle();
    if (now && now.booking_id !== bookingId && !/refunded|to approve/.test(booking?.cancel_reason || "")) {
      if (booking) await db.from("mentor_bookings").update({ status: "cancelled", cancelled_at: booking.cancelled_at || new Date().toISOString(), cancel_reason: `Paid after the hold ended · refund ${eur(CALL_FEE_CENTS)} ${TO_APPROVE}` }).eq("id", bookingId);
      await sendMail({ to: OFFICE, subject: `Check: €150 paid for a call that isn't booked`, text: `${nameOf(now)} (${now.email}) paid €150 for a discovery call that was no longer held for them (status: ${now.status}). The full refund is waiting for approval on the mentor portal board.`, onceKey: `ma-orphan-${bookingId}` });
    }
    return { booking };
  }
  if (booking && booking.status !== "booked") {
    // The hold was let go before the payment came through: hold it again only if the time is still free.
    const mentorSet = await settingsFor(moved.mentor_id);
    const s = Date.parse(booking.starts_at), e = Date.parse(booking.ends_at);
    const { data: near } = await db.from("mentor_bookings").select("id, starts_at, ends_at, status").eq("mentor_id", moved.mentor_id).eq("status", "booked").neq("id", bookingId)
      .gte("starts_at", new Date(s - 4 * 3600000).toISOString()).lte("starts_at", new Date(e + 4 * 3600000).toISOString());
    const free = s > Date.now() && !clashes({ startsMs: s, endsMs: e, bookings: near || [], bufferMin: mentorSet.buffer_minutes });
    const back = free ? await db.from("mentor_bookings").update({ status: "booked", cancel_reason: null, cancelled_at: null }).eq("id", bookingId) : { error: true };
    if (back.error) {
      // the time has gone: they pick again (not charged again), and the €150 goes back once the office approves
      await db.from("mentor_bookings").update({ status: "cancelled", cancel_reason: `Paid after the hold ended, time taken · refund ${eur(CALL_FEE_CENTS)} ${TO_APPROVE}` }).eq("id", bookingId);
      await db.from("mentor_applications").update({ status: "call_offered", booking_id: null, payment_intent_id: null, updated_at: new Date().toISOString() }).eq("id", id);
      await sendMail({ to: OFFICE, subject: `Check: late payment, time already taken`, text: `${nameOf(moved)} (${moved.email}) paid €150 after their held time was released, and that time has gone. They've been asked to pick another time. Approve the €150 refund on the mentor portal board.`, onceKey: `ma-late-${bookingId}` });
      await sendMail({ to: moved.email, subject: "Please pick another time for your discovery call", ...plain([`Hi ${first(moved.first_name)},`, `Your payment came through after the time you chose had been released, and someone else has since booked it. Sorry about that. Your €150 will be refunded to your card.`, `Please pick another time in your BirdBox account, under Mentorship: ${learnStartLink(moved.email, 30)}`, `BirdBox Coaching`]), onceKey: `ma-late-mentee-${bookingId}` });
      return { booking: null, app: moved };
    }
    await sendMail({ to: OFFICE, subject: `Check: late payment for a discovery call`, text: `${nameOf(moved)} (${moved.email}) paid €150 after their held time was released. The call has been put back in the mentor's diary.`, onceKey: `ma-late-${bookingId}` });
  }
  await db.from("mentor_bookings").update({ note: "BirdBox Mentorship discovery call (paid)" }).eq("id", bookingId);
  const mentor = await mentorById(moved.mentor_id);
  if (mentor && booking) for (const m of bookedEmails({ app: moved, mentor, booking, invoiceUrl: invoice.hosted_invoice_url })) await sendMail({ ...m, onceKey: `ma-booked-${bookingId}-${m.to}` });
  return { booking, app: moved };
}

export const isMentorshipCall = (invoice) => invoice?.metadata?.kind === CALL_KIND;

// ---------- the transcript (Whereby → mentor_bookings.transcript) ----------

// Fetch a finished transcript's text and save it on the call, then tell the
// mentor and info@. Used by the Whereby webhook and the hourly job.
export async function fetchTranscript(bookingId, timeoutMs = 8000) {
  const KEY = process.env.WHEREBY_API_KEY;
  if (!KEY) throw new Error("WHEREBY_API_KEY missing");
  const { data: b } = await db.from("mentor_bookings").select("*").eq("id", bookingId).maybeSingle();
  if (!b || !b.transcription_id || b.transcript) return false;
  // One id per transcription: a dropped call that restarts makes a second one, joined on in order.
  const ids = String(b.transcription_id).split(/\s+/).filter(Boolean);
  const signal = AbortSignal.timeout(timeoutMs);
  const parts = [];
  for (const tid of ids) {
    const res = await fetch(`https://api.whereby.dev/v1/transcriptions/${encodeURIComponent(tid)}/access-link?validForSeconds=600`, { headers: { Authorization: `Bearer ${KEY}` }, signal });
    if (!res.ok) throw new Error(`Whereby access-link ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const link = await res.json();
    const url = link.accessLink || link.url || link.downloadLink;
    if (!url) throw new Error("no transcript link");
    const file = await fetch(url, { signal });
    if (!file.ok) throw new Error(`transcript download ${file.status}`);
    parts.push((await file.text()).trim());
  }
  const text = parts.join("\n\n(The call reconnected here.)\n\n").slice(0, 500000);
  const { data: saved } = await db.from("mentor_bookings").update({ transcript: text, transcript_ready_at: new Date().toISOString() })
    .eq("id", b.id).is("transcript", null).select("id").maybeSingle();
  if (!saved) return false;
  const mentor = await mentorById(b.mentor_id);
  const lines = [`The transcript of the discovery call with ${b.mentee_name} is ready.`,
    `Open it from the call in the mentor portal (Calendar, or New mentees) and use it to write their Discovery Report.`,
    `${SITE}/portal/mentor/#new`];
  if (mentor?.email) await sendMail({ to: mentor.email, subject: `Transcript ready: ${b.mentee_name}`, text: [`Hi ${first(mentor.name)},`, ...lines, "BirdBox Coaching"].join("\n\n"), onceKey: `ma-transcript-${b.id}` });
  await sendMail({ to: OFFICE, subject: `Transcript ready: ${b.mentee_name} with ${mentor?.name || "their mentor"}`, text: lines.join("\n\n"), onceKey: `ma-transcript-office-${b.id}` });
  return true;
}


// ---------- moving and cancelling the discovery call (Nathan, 3 Dec 2026) ----------
//   the mentee can move it ONCE, free, up to 12 hours before
//   the mentee cancels more than 48 hours before → €145 back (€150 less a €5 card-fee charge), once the office approves
//   the mentee cancels later, or doesn't turn up → no refund
//   BirdBox cancels → €150 back, once the office approves; the mentee can book again
// The state lives in mentor_bookings.cancel_reason / note, so no extra columns.

export const MOVE_HOURS = 12, REFUND_HOURS = 48, REFUND_CENTS = 14500, CARD_FEE_CENTS = 500;
export const MOVED_MARK = "moved by mentee";
export const TO_APPROVE = "to approve";
const H = 3600000;

export const movedAlready = (b) => String(b?.note || "").includes(MOVED_MARK);
export const canMove = (b, now = Date.now()) => b?.status === "booked" && !movedAlready(b) && Date.parse(b.starts_at) - now >= MOVE_HOURS * H;
export const refundIfCancelled = (b, now = Date.now()) => Date.parse(b.starts_at) - now > REFUND_HOURS * H ? REFUND_CENTS : 0;
export const eur = (c) => `€${(c / 100).toFixed(c % 100 ? 2 : 0)}`;

async function appForBooking(b) {
  if (!b?.application_id) return null;
  const { data } = await db.from("mentor_applications").select("*").eq("id", b.application_id).maybeSingle();
  return data;
}

// The mentee moves their call to another open time (once).
export async function moveByMentee(app, startsAt) {
  const { data: b } = await db.from("mentor_bookings").select("*").eq("id", app.booking_id || "").maybeSingle();
  if (!b || app.status !== "call_booked") return { error: "There's no booked call to move." };
  if (movedAlready(b)) return { error: "You've already moved this call once. To change it again, reply to any of our emails." };
  if (!canMove(b)) return { error: `Calls can be moved up to ${MOVE_HOURS} hours before. To change it now, reply to any of our emails.` };
  const { slots } = await openingSlots(b.mentor_id, 21);
  const slot = slots.find((x) => x.starts_at === new Date(startsAt).toISOString());
  if (!slot) return { error: "That time has just gone. Please pick another." };
  const upd = await db.from("mentor_bookings").update({ starts_at: slot.starts_at, ends_at: slot.ends_at,
    note: `${b.note || "BirdBox Mentorship discovery call"} (${MOVED_MARK} from ${b.starts_at})`,
    room_url: null, host_url: null, meeting_id: null, call_language: null, room_opened_at: null }).eq("id", b.id).eq("status", "booked").select("*").maybeSingle();
  if (upd.error) { if (upd.error.code === "23505") return { error: "That time has just gone. Please pick another." }; throw upd.error; }
  if (!upd.data) return { error: "There's no booked call to move." };
  // someone booked an overlapping time at the same moment: put it back
  const set = await settingsFor(b.mentor_id), s = Date.parse(slot.starts_at), e = Date.parse(slot.ends_at);
  const { data: near } = await db.from("mentor_bookings").select("id, starts_at, ends_at, status").eq("mentor_id", b.mentor_id).eq("status", "booked").neq("id", b.id)
    .gte("starts_at", new Date(s - 4 * 3600000).toISOString()).lte("starts_at", new Date(e + 4 * 3600000).toISOString());
  if (clashes({ startsMs: s, endsMs: e, bookings: near || [], bufferMin: set.buffer_minutes })) {
    await db.from("mentor_bookings").update({ starts_at: b.starts_at, ends_at: b.ends_at, note: b.note }).eq("id", b.id);
    return { error: "That time has just gone. Please pick another." };
  }
  const nb = upd.data, mentor = await mentorById(b.mentor_id);
  const mentee = { name: nameOf(app), email: app.email };
  const invite = inviteFor({ booking: nb, mentor, mentee });
  const was = (tz) => when(b.starts_at, tz), now = (tz) => when(nb.starts_at, tz);
  await sendMail({ to: app.email, subject: `Discovery call moved: ${now(app.tz)}`, attachments: invite, ...plain([`Hi ${first(app.first_name)},`,
    `Your discovery call with ${mentor.name} is now ${now(app.tz)} (it was ${was(app.tz)}). The calendar invite is updated.`,
    `This was your one free move. To change it again, reply to this email.`, `BirdBox Coaching`]) });
  if (mentor.email) await sendMail({ to: mentor.email, subject: `Moved: discovery call with ${nameOf(app)}`, attachments: invite, ...plain([`Hi ${first(mentor.name)},`,
    `${nameOf(app)} has moved their discovery call to ${now(mentor.tz)} (it was ${was(mentor.tz)}). Your calendar invite is updated.`, `BirdBox Coaching`]) });
  await sendMail({ to: OFFICE, subject: `Discovery call moved: ${nameOf(app)} with ${mentor.name}`, ...plain([`${nameOf(app)} moved their call with ${mentor.name} to ${now("Europe/Dublin")} (was ${was("Europe/Dublin")}). That was their one free move.`]) });
  return { ok: true, booking: { starts_at: nb.starts_at, ends_at: nb.ends_at } };
}

// The mentee cancels their call.
export async function cancelByMentee(app) {
  const { data: b } = await db.from("mentor_bookings").select("*").eq("id", app.booking_id || "").maybeSingle();
  if (!b || app.status !== "call_booked" || b.status !== "booked") return { error: "There's no booked call to cancel." };
  if (Date.parse(b.starts_at) < Date.now()) return { error: "This call's time has passed." };
  const refund = refundIfCancelled(b);
  const reason = refund ? `Cancelled by mentee more than ${REFUND_HOURS} hours before · refund ${eur(refund)} ${TO_APPROVE}` : `Cancelled by mentee within ${REFUND_HOURS} hours · no refund`;
  const { data: done } = await db.from("mentor_bookings").update({ status: "cancelled", cancelled_at: new Date().toISOString(), cancel_reason: reason }).eq("id", b.id).eq("status", "booked").select("id").maybeSingle();
  if (!done) return { error: "There's no booked call to cancel." };
  await db.from("mentor_applications").update({ status: "withdrawn", updated_at: new Date().toISOString() }).eq("id", app.id);
  const mentor = await mentorById(b.mentor_id), mentee = { name: nameOf(app), email: app.email };
  const cancelInvite = inviteFor({ booking: b, mentor, mentee, cancel: true });
  await sendMail({ to: app.email, subject: "Your discovery call is cancelled", attachments: cancelInvite, ...plain([`Hi ${first(app.first_name)},`,
    `Your discovery call with ${mentor.name} on ${when(b.starts_at, app.tz)} is cancelled.`,
    refund ? `As you cancelled more than ${REFUND_HOURS} hours before, we'll refund ${eur(refund)} (the €150 less a €5 card-fee charge) to your card. You'll get an email when it's on its way; it can take 5 to 10 days to show.` : `As it was cancelled within ${REFUND_HOURS} hours of the call, the €150 isn't refundable.`,
    `If you'd like to join BirdBox Mentorship later, just reply to this email.`, `BirdBox Coaching`]) });
  if (mentor.email) await sendMail({ to: mentor.email, subject: `Cancelled: discovery call with ${nameOf(app)}`, attachments: cancelInvite, ...plain([`Hi ${first(mentor.name)},`, `${nameOf(app)} has cancelled their discovery call on ${when(b.starts_at, mentor.tz)}. It's off your calendar.`, `BirdBox Coaching`]) });
  await sendMail({ to: OFFICE, subject: refund ? `Refund ${eur(refund)} to approve: ${nameOf(app)} cancelled` : `Cancelled, no refund: ${nameOf(app)}`, ...plain([
    `${nameOf(app)} (${app.email}) cancelled their discovery call with ${mentor.name} on ${when(b.starts_at, "Europe/Dublin")}.`,
    refund ? `It was more than ${REFUND_HOURS} hours before, so ${eur(refund)} is due back. Approve it on New mentees: ${SITE}/portal/mentor/#a-allocate` : `It was within ${REFUND_HOURS} hours, so there's no refund.`]) });
  return { ok: true, refund };
}

// Staff cancelled a mentee's call (from the calendar): €150 due back once the office approves, and they can book again.
export async function onStaffCancelled(bookingId, by) {
  const { data: b } = await db.from("mentor_bookings").select("*").eq("id", bookingId).maybeSingle();
  const app = await appForBooking(b);
  if (!b || !app || app.booking_id !== b.id || app.status !== "call_booked") return;
  await db.from("mentor_bookings").update({ cancel_reason: `Cancelled by BirdBox${by ? " (" + by + ")" : ""} · refund ${eur(CALL_FEE_CENTS)} ${TO_APPROVE}${b.cancel_reason ? " · " + b.cancel_reason : ""}` }).eq("id", b.id);
  await db.from("mentor_applications").update({ status: "call_offered", booking_id: null, reminded_at: null, mentor_replied_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", app.id);
  const mentor = await mentorById(b.mentor_id), link = learnStartLink(app.email, 30);
  await sendMail({ to: app.email, subject: "We need to rearrange your discovery call", attachments: inviteFor({ booking: b, mentor, mentee: { name: nameOf(app), email: app.email }, cancel: true }),
    text: [`Hi ${first(app.first_name)},`, `We're sorry: ${mentor.name} can't make your discovery call on ${when(b.starts_at, app.tz)}, so it's cancelled.`, `Your €150 will be refunded in full. Please pick a new time in your BirdBox account, under Mentorship: ${link}`, `BirdBox Coaching`].join("\n\n"),
    html: shell(`<p>Hi ${esc(first(app.first_name))},</p><p>We're sorry: ${esc(mentor.name)} can't make your discovery call on ${esc(when(b.starts_at, app.tz))}, so it's cancelled.</p><p>Your €150 will be refunded in full. Please pick a new time in your BirdBox account.</p>${button(link, "Pick a new time")}<p>BirdBox Coaching</p>`) });
  await sendMail({ to: OFFICE, subject: `Refund ${eur(CALL_FEE_CENTS)} to approve: we cancelled ${nameOf(app)}'s call`, ...plain([`${mentor.name}'s discovery call with ${nameOf(app)} on ${when(b.starts_at, "Europe/Dublin")} was cancelled by us${by ? " (" + by + ")" : ""}. They've been asked to book a new time.`, `${eur(CALL_FEE_CENTS)} is due back. Approve it on New mentees: ${SITE}/portal/mentor/#a-allocate`]) });
}

// Staff moved a mentee's call (from the calendar): tell the mentee, with the updated invite.
export async function onStaffMoved(bookingId, oldStartsAt) {
  const { data: b } = await db.from("mentor_bookings").select("*").eq("id", bookingId).maybeSingle();
  const app = await appForBooking(b);
  if (!b || !app || app.booking_id !== b.id) return;
  await db.from("mentor_bookings").update({ room_url: null, host_url: null, meeting_id: null, call_language: null, room_opened_at: null }).eq("id", b.id);
  const mentor = await mentorById(b.mentor_id), invite = inviteFor({ booking: b, mentor, mentee: { name: nameOf(app), email: app.email } });
  await sendMail({ to: app.email, subject: `Your discovery call has moved: ${when(b.starts_at, app.tz)}`, attachments: invite, ...plain([`Hi ${first(app.first_name)},`,
    `${mentor.name} has had to move your discovery call. It's now ${when(b.starts_at, app.tz)} (it was ${when(oldStartsAt, app.tz)}). The calendar invite is updated.`,
    `If the new time doesn't suit you, just reply to this email.`, `BirdBox Coaching`]) });
}

// The office approves a refund: €145 (mentee cancelled in time) or €150 (we cancelled).
export async function approveRefund(bookingId, byName) {
  const { data: b } = await db.from("mentor_bookings").select("*").eq("id", bookingId).maybeSingle();
  if (!b || !String(b.cancel_reason || "").includes(TO_APPROVE)) return { error: "No refund is waiting for this call." };
  const amount = /refund €150/.test(b.cancel_reason) ? CALL_FEE_CENTS : REFUND_CENTS;
  const found = await stripe.invoices.search({ query: `metadata['booking_id']:'${b.id}'` });
  const inv = (found.data || []).find((i) => i.status === "paid");
  if (!inv) return { error: "The €150 payment for this call wasn't found in Stripe. Refund it there by hand." };
  let pi = typeof inv.payment_intent === "string" ? inv.payment_intent : inv.payment_intent?.id;
  if (!pi) { const full = await stripe.invoices.retrieve(inv.id, { expand: ["payments"] }); pi = full.payments?.data?.[0]?.payment?.payment_intent || null; }
  if (!pi) return { error: "The payment couldn't be found in Stripe. Refund it there by hand." };
  const refund = await stripe.refunds.create({ payment_intent: pi, amount, metadata: { kind: CALL_KIND, booking_id: b.id, approved_by: byName || "" } }, { idempotencyKey: `ma-refund-${b.id}` });
  await db.from("mentor_bookings").update({ cancel_reason: b.cancel_reason.replace(TO_APPROVE, `refunded ${new Date().toISOString().slice(0, 10)}${byName ? " by " + byName : ""}`) }).eq("id", b.id);
  const app = await appForBooking(b);
  if (app) await sendMail({ to: app.email, subject: `Refund on its way: ${eur(amount)}`, ...plain([`Hi ${first(app.first_name)},`, `We've refunded ${eur(amount)} for your BirdBox Mentorship discovery call to the card you paid with. It can take 5 to 10 days to show.`, `BirdBox Coaching`]) });
  return { ok: true, amount, refund: refund.id };
}

// ---------- step 7: the Discovery Report and the subscription (Nathan, 3 Dec 2026) ----------
//   the mentor edits the drafted report and sends it → it goes into the
//   mentee's portfolio in Learn. With the offer, Learn shows "Confirm your
//   mentorship" → Stripe Checkout (card entered again, Nathan 25 Nov), €70
//   (or €85 with Nathan) a week, paid every 4 weeks, first payment on the
//   start date (4 Jan 2027). "Not a fit": the report is sent, no offer.

export const SUB_KIND = "mentorship-sub";
const REPORT_FIELDS = ["where_you_are", "what_you_want", "strengths", "focus_areas", "first_steps", "starting_topics"];

export function cleanReport(b = {}) {
  const s = (v, n = 2000) => String(v ?? "").trim().slice(0, n);
  const list = (v, n = 6) => (Array.isArray(v) ? v : []).map((x) => s(x, 400)).filter(Boolean).slice(0, n);
  return {
    where_you_are: s(b.where_you_are), what_you_want: s(b.what_you_want),
    strengths: list(b.strengths), first_steps: list(b.first_steps), starting_topics: list(b.starting_topics),
    focus_areas: (Array.isArray(b.focus_areas) ? b.focus_areas : []).map((f) => ({ title: s(f?.title, 200), why: s(f?.why, 800) })).filter((f) => f.title).slice(0, 5),
  };
}

export function reportText(body) {
  const r = cleanReport(body);
  return [
    `Where you are now\n${r.where_you_are}`,
    `What you want from mentorship\n${r.what_you_want}`,
    r.strengths.length ? `Your strengths\n${r.strengths.map((x) => "- " + x).join("\n")}` : "",
    `Your three focus areas\n${r.focus_areas.map((f, i) => `${i + 1}. ${f.title}: ${f.why}`).join("\n")}`,
    r.first_steps.length ? `First steps\n${r.first_steps.map((x) => "- " + x).join("\n")}` : "",
    r.starting_topics.length ? `Where we'll start\n${r.starting_topics.map((x) => "- " + x).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
}

export async function sendReport(app, body, outcome, byStaff) {
  if (!REPORT_FIELDS.length || !["offer", "not_a_fit"].includes(outcome)) return { error: "Choose whether to offer mentorship." };
  const r = cleanReport(body);
  if (!r.where_you_are || r.focus_areas.length < 1) return { error: "The report needs at least 'Where you are now' and one focus area." };
  const now = new Date().toISOString();
  const { data: sent } = await db.from("mentor_reports").update({ status: "sent", body: r, outcome, sent_at: now, sent_by: byStaff.id, updated_at: now })
    .eq("application_id", app.id).neq("status", "sent").select("id").maybeSingle();
  if (!sent) return { error: "This report has already been sent, or there's no draft yet." };
  await db.from("mentor_applications").update({ status: outcome === "offer" ? "accepted" : "declined", updated_at: now }).eq("id", app.id);
  const mentor = await mentorById(app.mentor_id), link = learnStartLink(app.email, 30);
  const offer = outcome === "offer";
  const lines = [`Hi ${first(app.first_name)},`, `Thank you for your discovery call. ${mentor.name} has written your Discovery Report, and it's in your mentorship portfolio in your BirdBox account.`,
    offer ? `${first(mentor.name)} would love to work with you. You can confirm your mentorship there too: it starts on Monday 4 January 2027.` : `${first(mentor.name)} has explained in the report what we think is the right next step for you.`,
    `Open my BirdBox account: ${link}`, `BirdBox Coaching`];
  await sendMail({ to: app.email, subject: "Your Discovery Report is ready", text: lines.join("\n\n"),
    html: shell(`${lines.slice(0, 3).map((l) => `<p>${esc(l)}</p>`).join("")}${button(link, offer ? "Read my report and confirm" : "Read my report")}<p>BirdBox Coaching</p>`), onceKey: `ma-report-${app.id}` });
  await sendMail({ to: OFFICE, subject: `Discovery Report sent: ${nameOf(app)} (${offer ? "offered mentorship" : "not a fit"})`, ...plain([
    `${mentor.name} sent ${nameOf(app)}'s Discovery Report${byStaff.id !== app.mentor_id ? ` (sent by ${byStaff.full_name})` : ""}.`,
    offer ? "They've been offered mentorship and can confirm in Learn." : "Marked not a fit: no offer was made.", "", reportText(r)]) });
  return { ok: true };
}

const DAY_MS = 86400000;
export const MENTORSHIP_START = "2027-01-04";

// Stripe Checkout for the subscription: their mentor's weekly price × 4, every 4 weeks.
export async function subscriptionCheckout(app, origin) {
  if (app.status !== "accepted" || app.stripe_subscription_id) return { error: app.stripe_subscription_id ? "You're already enrolled." : "There's no offer to confirm." };
  // Already confirmed on Stripe (the webhook hasn't landed yet), or a Checkout page still open: never a second subscription.
  if (!app.stripe_customer_id) return { error: "We couldn't find your saved details. Please reply to any of our emails and we'll sort it." };
  const subs = await stripe.subscriptions.list({ customer: app.stripe_customer_id, status: "all", limit: 20 });
  const live = (subs.data || []).find((x) => x.metadata?.kind === SUB_KIND && x.metadata?.application_id === app.id && ["trialing", "active", "past_due", "incomplete"].includes(x.status));
  if (live) return { error: "You're already enrolled. It can take a minute to show here: refresh the page." };
  const open = await stripe.checkout.sessions.list({ customer: app.stripe_customer_id, status: "open", limit: 20 });
  const mine = (open.data || []).find((x) => x.metadata?.kind === SUB_KIND && x.metadata?.application_id === app.id && x.url);
  if (mine) return { url: mine.url };
  const { MENTOR_TEAM, priceOf } = await import("../../portal/mentor/mentor-team.js");
  const team = MENTOR_TEAM.find((m) => m.id === app.mentor_id);
  const weekly = priceOf(team || {}), gross = weekly * 4 * 100;
  const mentor = await mentorById(app.mentor_id);
  let amount = gross, taxRates;
  const vat = await vatFor(app);
  if (!vat.reverse) {
    const tr = vat.taxRate;
    if (tr) {
      taxRates = [tr];
      const rate = await stripe.taxRates.retrieve(tr);
      if (!rate.inclusive) {
        const pct = Number(rate.percentage) || 0, base = Math.round(gross / (1 + pct / 100));
        const tries = [0, 1, -1, 2, -2, 3, -3].map((d) => base + d);
        amount = tries.find((x) => x + Math.round(x * pct / 100) === gross) ?? tries.filter((x) => x + Math.round(x * pct / 100) < gross).sort((a, b) => b - a)[0] ?? base;
      }
    }
  }
  // first payment on the start date; after that date has passed, straight away
  const startMs = Date.parse(`${app.starts_on || MENTORSHIP_START}T08:00:00Z`);
  const trialEnd = startMs - Date.now() > 2 * DAY_MS ? Math.floor(startMs / 1000) : null;
  const meta = { kind: SUB_KIND, application_id: app.id, mentor_id: app.mentor_id };
  const session = await stripe.checkout.sessions.create({
    mode: "subscription", customer: app.stripe_customer_id, currency: "eur",
    payment_method_types: ["card"], payment_method_collection: "always",
    line_items: [{ quantity: 1, ...(taxRates ? { tax_rates: taxRates } : {}), price_data: {
      currency: "eur", unit_amount: amount, recurring: { interval: "week", interval_count: 4 },
      product_data: { name: `BirdBox Mentorship with ${mentor?.name || "your mentor"}`, description: `€${weekly} a week, paid every 4 weeks` } } }],
    subscription_data: { metadata: meta, ...(trialEnd ? { trial_end: trialEnd } : {}), description: `BirdBox Mentorship with ${mentor?.name || "your mentor"}` },
    metadata: meta,
    custom_text: { submit: { message: trialEnd ? `Your first payment of €${weekly * 4} is taken on ${new Date(startMs).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, when your mentorship starts, then every 4 weeks. Cancel any time from your BirdBox account.` : `€${weekly * 4} now, then every 4 weeks. Cancel any time from your BirdBox account.` } },
    success_url: `${origin}/learn/?mentorship=enrolled#mentorship`,
    cancel_url: `${origin}/learn/#mentorship`,
  }, { idempotencyKey: `ma-sub-${app.id}-${Math.floor(Date.now() / 600000)}` });
  return { url: session.url };
}

export const isMentorshipSub = (session) => session?.metadata?.kind === SUB_KIND;

// Checkout finished: they're enrolled.
export async function onSubscriptionConfirmed(session) {
  const id = session.metadata?.application_id;
  if (!id) return;
  const sub = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
  const { data: app } = await db.from("mentor_applications").update({ stripe_subscription_id: sub, enrolled_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", id).is("stripe_subscription_id", null).select("*").maybeSingle();
  if (!app) {
    // A second subscription for someone already enrolled: cancel it before it ever charges, and tell the office.
    const { data: had } = await db.from("mentor_applications").select("first_name, last_name, email, stripe_subscription_id").eq("id", id).maybeSingle();
    if (sub && had?.stripe_subscription_id && had.stripe_subscription_id !== sub) {
      let cancelled = false;
      try { await stripe.subscriptions.cancel(sub); cancelled = true; } catch (err) { console.error("mentorship second sub cancel", err.message); }
      await sendMail({ to: OFFICE, subject: `Check: second mentorship subscription for ${nameOf(had)}`, text: `${nameOf(had)} (${had.email}) confirmed their mentorship twice. The first subscription (${had.stripe_subscription_id}) is kept. The second (${sub}) ${cancelled ? "has been cancelled. Check in Stripe that nothing was charged on it." : "could NOT be cancelled: cancel it in Stripe now."}`, onceKey: `ma-sub2-${sub}` });
    }
    return;
  }
  const mentor = await mentorById(app.mentor_id);
  await sendMail({ to: app.email, subject: "You're enrolled: BirdBox Mentorship starts 4 January", ...plain([`Hi ${first(app.first_name)},`,
    `You're enrolled in BirdBox Mentorship with ${mentor.name}, starting Monday 4 January 2027. Your first payment is taken then, and every 4 weeks after. You can manage or cancel your mentorship in your BirdBox account, under Mentorship.`,
    `${first(mentor.name)} will be in touch about your first weekly call.`, `BirdBox Coaching`]), onceKey: `ma-enrolled-${app.id}` });
  if (mentor.email) await sendMail({ to: mentor.email, subject: `Enrolled: ${nameOf(app)}`, ...plain([`Hi ${first(mentor.name)},`, `${nameOf(app)} has confirmed their mentorship with you, starting Monday 4 January 2027.`, `BirdBox Coaching`]) });
  await sendMail({ to: OFFICE, subject: `Enrolled: ${nameOf(app)} with ${mentor.name}`, ...plain([`${nameOf(app)} (${app.email}) confirmed their BirdBox Mentorship subscription with ${mentor.name}. Stripe subscription ${sub}.`]) });
}

// Manage payments in Learn: Stripe's own page for their subscription.
export async function billingPortal(app, origin) {
  if (!app.stripe_customer_id || !app.stripe_subscription_id) return { error: "No mentorship subscription found." };
  const s = await stripe.billingPortal.sessions.create({ customer: app.stripe_customer_id, return_url: `${origin}/learn/#mentorship` });
  return { url: s.url };
}

// ---------- a 4-weekly payment fails (Nathan, 3 Dec 2026) ----------
// info@ is told every time, with the amount and when Stripe tries again; the
// mentee gets a short note with a link to update their card. When Stripe has
// no more retries left (next_payment_attempt empty), info@ and the mentor are
// told it's the last one, so somebody follows up. Nothing is changed or
// cancelled here: the office decides.

export function mentorshipSubMeta(invoice) {
  const m = invoice?.parent?.subscription_details?.metadata || invoice?.subscription_details?.metadata || null;
  return m && m.kind === SUB_KIND ? m : null;
}

export async function onSubscriptionPaymentFailed(invoice) {
  const meta = mentorshipSubMeta(invoice);
  if (!meta?.application_id) return;
  const { data: app } = await db.from("mentor_applications").select("*").eq("id", meta.application_id).maybeSingle();
  const mentor = app ? await mentorById(app.mentor_id) : null;
  const amount = `€${((invoice.amount_due || 0) / 100).toFixed(2)}`;
  const next = invoice.next_payment_attempt ? new Date(invoice.next_payment_attempt * 1000) : null;
  const who = app ? `${nameOf(app)} (${app.email})` : invoice.customer_email || "A mentee";
  const lastTry = !next;
  await sendMail({ to: OFFICE, subject: lastTry ? `Mentorship payment failed, no more retries: ${app ? nameOf(app) : who}` : `Mentorship payment failed: ${app ? nameOf(app) : who}`,
    ...plain([`${who}'s BirdBox Mentorship payment of ${amount}${mentor ? ` (mentor ${mentor.name})` : ""} failed. Attempt ${invoice.attempt_count || 1}.`,
      lastTry ? "Stripe has no more automatic retries for this payment. Please contact them; their mentorship hasn't been changed or cancelled." : `Stripe will try again on ${next.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}. They've been asked to update their card.`,
      `Stripe invoice: ${invoice.hosted_invoice_url || invoice.id}`]),
    onceKey: `ma-subfail-${invoice.id}-${invoice.attempt_count || 1}` });
  if (app) {
    const link = learnStartLink(app.email, 14);
    await sendMail({ to: app.email, subject: "We couldn't take your mentorship payment",
      text: [`Hi ${first(app.first_name)},`, `Your BirdBox Mentorship payment of ${amount} didn't go through.${next ? ` We'll try again on ${next.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.` : ""}`, `You can update your card in your BirdBox account, under Mentorship → Manage payments: ${link}`, `If anything's changed, just reply to this email.`, `BirdBox Coaching`].join("\n\n"),
      html: shell(`<p>Hi ${esc(first(app.first_name))},</p><p>Your BirdBox Mentorship payment of ${esc(amount)} didn't go through.${next ? ` We'll try again on ${esc(next.toLocaleDateString("en-GB", { day: "numeric", month: "long" }))}.` : ""}</p><p>You can update your card in your BirdBox account, under Mentorship → Manage payments.</p>${button(link, "Update my card")}<p>If anything's changed, just reply to this email.</p><p>BirdBox Coaching</p>`),
      onceKey: `ma-subfail-mentee-${invoice.id}-${invoice.attempt_count || 1}` });
    if (lastTry && mentor?.email) await sendMail({ to: mentor.email, subject: `Payment problem: ${nameOf(app)}`, ...plain([`Hi ${first(mentor.name)},`, `${nameOf(app)}'s mentorship payment has failed and Stripe won't retry it again. The office is following up; you don't need to do anything, but you may want to hold off booking their next call until it's sorted.`, `BirdBox Coaching`]) });
  }
}
