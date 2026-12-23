// netlify/functions/course-admin.mjs
//
// The three admin actions the portal calls: moving a course to a new
// date, resending a registration confirmation, and cancelling.
//
// Cancelling is deliberately not automated. It would mean issuing real
// refunds through Stripe, and a mistake there is irreversible. Until
// that is built properly the button says so plainly rather than
// pretending to have done it.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { levelIn } from "../../i18n/core.js"; // "Level" in course names, per language
import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { sendConfirmation, recordInstalmentPaid, invoiceIntent } from "./stripe-webhook.mjs";
import { BOTH, keepOnlineOnly } from "../lib/online-bolt-on.mjs";
import { WITH_TEE, cancelTee } from "../lib/tee.mjs";
import { secondHost } from "./course-email-send.mjs";
import { localise, siteLang, langName } from "../lib/email-lang.mjs";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

const OFFICE = "info@birdboxcoaching.com";
const FROM = process.env.ALERT_FROM || "alerts@send.birdboxcoaching.com";
const SITE_URL = (process.env.SITE_URL || "https://warm-beijinho-9a5b1c.netlify.app")
  .replace(/\/+$/, "");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const __watched = async (request) => {
  if (request.method !== "POST") return json({ error: "Use POST" }, 405);

  try {
    const token = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
    if (!token) return json({ error: "Not signed in" }, 401);

    const { data: auth, error: authErr } = await supabase.auth.getUser(token);
    if (authErr || !auth || !auth.user) return json({ error: "Not signed in" }, 401);

    const { data: me } = await supabase
      .from("staff")
      .select("id, full_name, role, active")
      .eq("id", auth.user.id)
      .maybeSingle();

    if (!me || !me.active) return json({ error: "Not a member of staff" }, 403);
    if (me.role !== "admin") return json({ error: "Only an admin can do this" }, 403);

    const body = await request.json();

    switch (body.action) {
      case "reschedule":            return await reschedule(body, me);
      case "send_registration_email": return await sendRegistrationEmail(body);
      case "cancel_preview":        return await cancelPreview(body);
      case "cancel":                return await cancel(body, me);
      case "refund_registration":   return await refundRegistration(body, me);
      case "partial_refund":        return await partialRefund(body, me);
      case "reconcile_payments":    return await reconcilePayments(body);
      default:
        return json({ error: `Unknown action "${body.action}".` }, 400);
    }
  } catch (err) {
    console.error("course-admin failed:", err);
    return json({ error: err.message || "That did not work." }, 500);
  }
};

// ---------------------------------------------------------------
// Move a course to a new date and tell everybody.

async function reschedule({ courseId, startsAt, endsAt }, me) {
  if (!courseId || !startsAt) return json({ error: "A course and a new start are needed." }, 400);

  const when = new Date(startsAt);
  if (isNaN(when.getTime())) return json({ error: "That start date could not be read." }, 400);

  const { data: course, error: cErr } = await supabase
    .from("courses")
    .select("id, brand, title, city, country, venue_name, address, starts_at, ends_at, timezone, slug, host_name, host_email, host2_email")
    .eq("id", courseId)
    .single();

  if (cErr || !course) return json({ error: "Course not found" }, 404);

  const wasStart = course.starts_at;

  const { error: uErr } = await supabase
    .from("courses")
    .update({ starts_at: startsAt, ends_at: endsAt || null })
    .eq("id", courseId);

  if (uErr) return json({ error: "Could not move the date: " + uErr.message }, 500);

  // Any balance still to collect moves with the course, so nobody is
  // charged for a date that no longer exists.
  const { data: regs } = await supabase
    .from("registrations")
    .select("id, first_name, last_name, email, status, payment_status, site_language")
    .eq("course_id", courseId);

  const active = (regs || []).filter(
    (r) => (r.status || "active") === "active" &&
           r.payment_status !== "refunded" &&
           r.email
  );

  if (active.length) {
    const balanceDue = new Date(when.getTime() - 14 * 86400000).toISOString().slice(0, 10);
    const { error: pErr } = await supabase
      .from("payments")
      .update({ due_date: balanceDue })
      .in("registration_id", active.map((r) => r.id))
      .gt("sequence", 1)
      .neq("status", "paid");
    if (pErr) console.error("Could not move outstanding balances:", pErr.message);
  }

  const tz = safeZone(course.timezone);
  const oldWhen = longDate(wasStart, tz);
  const newWhen = longDate(startsAt, tz);
  const newTime = shortTime(startsAt, tz);
  const where = [course.venue_name, course.city].filter(Boolean).join(", ");

  // ---- participants ----------------------------------------
  let emailed = 0;
  for (const r of active) {
    // in the language they booked in (dates and "Level" too)
    let ok = false;
    // their language first; the whole email in English if any line has no translation
    for (const L of tryLangs(siteLang(r.site_language))) {
    const title = titleIn(course.title, L);
    const oldWhen = longDate(wasStart, tz, L);
    const newWhen = longDate(startsAt, tz, L);
    const sentAs = await send({
      to: r.email,
      lang: L,
      keep: [title, course.title, where, r.first_name],
      subject: `A change of date for ${title}`,
      text:
`Hello ${r.first_name || "there"},

I am sorry — we have had to move the date of ${title}, and I know that is not what you were expecting to read.

You booked this in good faith and may well have arranged time off, travel or cover to be there. Changing it on you is not something we do lightly, and I am sorry for the disruption it causes.

THE NEW DATE

It was ${oldWhen}.

It is now ${newWhen}, starting at ${newTime}${where ? `, at ${where}` : ""}.

YOUR PLACE

Nothing else changes. Your place moves with the course, and so does any balance still to pay — you do not need to do anything to keep it.

IF THE NEW DATE DOES NOT WORK

Please just reply to this email and tell us. We will find something that does — a place on another course, or a credit to use when it suits you. There is no deadline on that and no awkwardness in asking.

Thank you for bearing with us. We are looking forward to seeing you.

BirdBox Coaching
${SITE_URL}/c/${course.slug}/`,
      brand: course.brand,
    });
      if (sentAs !== "missing") { ok = sentAs; break; }
    }
    if (ok) emailed++;
    if (ok) {
      await logEmail({
        courseId: course.id,
        registrationId: r.id,
        kind: "rescheduled",
        subject: `${course.title} has moved to ${longDate(startsAt, tz)}`,
        body: "Sent automatically when the course was " +
              "moved.",
      });
    }
  }

  // ---- coaches ---------------------------------------------
  const { data: staffRows } = await supabase
    .from("course_staff")
    .select("role, staff ( full_name, email, active )")
    .eq("course_id", courseId);

  const coaches = (staffRows || [])
    .map((row) => ({ role: row.role, ...(row.staff || {}) }))
    .filter((c) => c.active && c.email);

  let coachesEmailed = 0;
  for (const c of coaches) {
    const ok = await send({
      to: c.email,
      subject: `Date changed: ${course.title}`,
      text:
`Hi ${(c.full_name || "there").split(" ")[0]},

${course.title} has been moved. You are down as ${c.role === "lead_coach" ? "lead coach" : "an assistant"} on this one, so you will want to check your own arrangements.

THE NEW DATE

It was ${oldWhen}.

It is now ${newWhen}, starting at ${newTime}${where ? `, at ${where}` : ""}.

WHAT HAS BEEN DONE

${active.length} participant${active.length === 1 ? " has" : "s have"} been emailed and told they can move to another course or take a credit if the new date does not suit them. Any balance still to collect has moved with the course.

Moved by ${me.full_name}.

${SITE_URL}/portal/`,
      brand: course.brand,
    });
    if (ok) coachesEmailed++;
  }

  // ---- and the host ----------------------------------------
  // Their gym, their staffing, their diary. They were not being told
  // at all, which is the one person who cannot find out from the
  // website that the date has changed.
  let hostEmailed = false;
  if (course.host_email) {
    hostEmailed = await send({
      to: course.host_email,
      cc: secondHost(course),
      subject: `A change of date for ${course.title}`,
      text:
`Hi ${(course.host_name || "there").split(" ")[0]},

Following our conversation, this is to confirm that ${course.title} has now been moved in our system.

THE NEW DATE

It was ${oldWhen}.

It is now ${newWhen}, starting at ${newTime}${where ? `, at ${where}` : ""}.

WHAT HAS BEEN DONE

${active.length} participant${active.length === 1 ? " has" : "s have"} been emailed and told their place moves with the course. Anyone the new date does not suit can move to another one or take a credit.

The registration page is unchanged and now shows the new date, so anything you have already shared still works:
${SITE_URL}/c/${course.slug}/

IF ANYTHING HERE IS NOT AS WE AGREED

Reply and tell us — better now than closer to the day.

Thank you for being flexible with this one.

BirdBox Coaching
${OFFICE}`,
      brand: course.brand,
    });

    if (hostEmailed) {
      await logEmail({
        courseId: course.id,
        kind: "rescheduled_host",
        subject: `A change of date for ${course.title}`,
        body: `Confirmed to ${course.host_email} that the date moved to ${newWhen}.`,
      });
    }
  }

  return json({
    moved: true,
    participants: active.length,
    emailed,
    coachesEmailed,
    hostEmailed,
  });
}

// ---------------------------------------------------------------
// Resend somebody their registration confirmation.

async function sendRegistrationEmail({ registration_id }) {
  if (!registration_id) return json({ error: "No registration given." }, 400);

  // The person and the course are read separately, and the course with
  // "*", so a renamed or missing course column can never make a real
  // registration look like it does not exist — which is what was
  // happening before.
  const { data: person, error } = await supabase
    .from("registrations")
    .select("id, first_name, last_name, email, course_id, site_language")
    .eq("id", registration_id)
    .maybeSingle();

  if (error) return json({ error: "Could not read the registration: " + error.message }, 500);
  if (!person) return json({ error: "Registration not found" }, 404);

  const { data: courseRow } = await supabase
    .from("courses").select("*").eq("id", person.course_id).maybeSingle();
  const reg = { ...person, courses: courseRow || {} };
  if (!reg.email) return json({ error: "That registration has no email address." }, 400);

  // The same confirmation the website sends after checkout — dates,
  // venue, what to bring, the manual. Only TCC and TGC have that copy;
  // anything else falls through to the short version below.
  const branded = await sendConfirmation({
    courseId: reg.course_id,
    email: reg.email,
    firstName: reg.first_name || "there",
    option: "full",
    balanceCents: 0,
    online: null,
    lang: reg.site_language,
  });
  if (branded === "sent") return json({ sent: 1 });
  if (branded === "failed") {
    return json({ error: "The email provider rejected it. Check the address is right, then try again." }, 502);
  }

  const course = reg.courses || {};
  const tz = safeZone(course.timezone);
  const where = [course.venue_name, course.address, course.city].filter(Boolean).join(", ");

  let ok = false;
  // their language first; the whole email in English if any line has no translation
  for (const L of tryLangs(siteLang(reg.site_language))) {
  const title = titleIn(course.title, L);
  const sentAs = await send({
    to: reg.email,
    lang: L,
    keep: [title, course.title, where, reg.first_name],
    subject: `You are registered for ${title}`,
    text:
`Hello ${reg.first_name || "there"},

You are registered for ${title}.

When:  ${longDate(course.starts_at, tz, L)}, from ${shortTime(course.starts_at, tz)}
Where: ${where || "to be confirmed"}

We will be in touch again before the course with the full details for the day.

If anything here looks wrong, reply to this email and we will put it right.

BirdBox Coaching
${SITE_URL}/c/${course.slug}/`,
    brand: course.brand,
  });
    if (sentAs !== "missing") { ok = sentAs; break; }
  }

  if (!ok) return json({ error: "The email was rejected." }, 502);
  return json({ sent: 1 });
}

// ---------------------------------------------------------------
// Cancelling a course. Clause 1.5 of the terms: if we cancel and cannot
// offer a suitable alternative, the participant gets a full refund. No
// administration fee — that is clause 1.4, for refunds they ask for.
//
// Two steps on purpose. The preview shows exactly what would move
// before any of it does, because a refund cannot be taken back.

// What each person paid, and what would happen to them.
async function cancelPlan(courseId) {
  const { data: regs, error } = await supabase
    .from("registrations")
    .select("id, first_name, last_name, email, status, payment_status, currency, site_language")
    .eq("course_id", courseId);

  if (error) throw new Error("registrations: " + error.message);

  const active = (regs || []).filter((r) => (r.status || "active") === "active");
  if (!active.length) return [];

  const { data: pays, error: pErr } = await supabase
    .from("payments")
    .select("id, registration_id, sequence, amount_cents, kind, status, charged_at, stripe_payment_intent_id, stripe_invoice_id, refunded_at")
    .in("registration_id", active.map((r) => r.id));

  if (pErr) throw new Error("payments: " + pErr.message);
  await fillMissingIntents(pays);

  const byReg = {};
  for (const p of pays || []) (byReg[p.registration_id] = byReg[p.registration_id] || []).push(p);

  return active.map((r) => {
    const rows = byReg[r.id] || [];

    // Whether money actually moved is answered by charged_at, not by
    // the status label. An earlier version of this filtered on a status
    // value that does not exist in the enum, so nothing matched and
    // four charged payments were marked cancelled instead of refunded.
    // charged_at is a fact about what happened; status is a label that
    // can be wrong.
    const wasTaken = (p) => !!p.charged_at && p.status !== "refunded" && !p.refunded_at;

    // Taken, and not yet given back.
    const toRefund = rows.filter((p) => wasTaken(p) && p.stripe_payment_intent_id);

    // Never taken, so there is nothing to give back — these are simply
    // stopped so nobody is charged for a course that is not happening.
    const toCancel = rows.filter(
      (p) => !p.charged_at && p.status !== "refunded" && p.status !== "cancelled"
    );

    // Taken, but with no Stripe reference recorded, so it cannot be
    // refunded automatically. Flagged rather than quietly skipped.
    const stuck = rows.filter((p) => wasTaken(p) && !p.stripe_payment_intent_id);

    return {
      registration_id: r.id,
      name: [r.first_name, r.last_name].filter(Boolean).join(" ").trim(),
      email: r.email,
      lang: r.site_language || null,
      hasOnline: rows.some((p) => p.kind === BOTH),
      currency: r.currency || "EUR",
      refundCents: toRefund.reduce((n, p) => n + (p.amount_cents || 0), 0),
      cancelCents: toCancel.reduce((n, p) => n + (p.amount_cents || 0), 0),
      stuckCents: stuck.reduce((n, p) => n + (p.amount_cents || 0), 0),
      refundIds: toRefund.map((p) => p.id),
      cancelIds: toCancel.map((p) => p.id),
    };
  });
}

// Plan payments taken from about 20 Oct 2026 until this fix were saved
// without their Stripe reference, so refunds skipped them. Before any
// refund, look up the missing ones from their Stripe invoice and save
// them, so the money can be given back automatically.
async function fillMissingIntents(rows) {
  for (const p of rows || []) {
    if (!p.charged_at || p.stripe_payment_intent_id || !p.stripe_invoice_id) continue;
    if (p.refunded_at || p.status === "refunded") continue;
    try {
      const inv = await stripe.invoices.retrieve(p.stripe_invoice_id);
      if (inv.status !== "paid") continue;
      const pi = await invoiceIntent(inv);
      if (!pi) continue;
      await supabase.from("payments").update({ stripe_payment_intent_id: pi }).eq("id", p.id);
      p.stripe_payment_intent_id = pi;
    } catch (err) {
      console.error("Could not find the Stripe payment for", p.stripe_invoice_id, err.message);
    }
  }
  return rows;
}

async function cancelPreview({ courseId }) {
  if (!courseId) return json({ error: "No course given." }, 400);

  const { data: course } = await supabase
    .from("courses")
    .select("id, brand, title, starts_at, timezone, cancelled_at")
    .eq("id", courseId)
    .maybeSingle();

  if (!course) return json({ error: "Course not found" }, 404);

  const plan = await cancelPlan(courseId);

  return json({
    preview: true,
    title: course.title,
    alreadyCancelled: !!course.cancelled_at,
    people: plan,
    totalRefund: plan.reduce((n, p) => n + p.refundCents, 0),
    totalCancel: plan.reduce((n, p) => n + p.cancelCents, 0),
    totalStuck: plan.reduce((n, p) => n + p.stuckCents, 0),
    currency: plan.length ? plan[0].currency : "EUR",
  });
}

async function cancel({ courseId, reason }, me) {
  if (!courseId) return json({ error: "No course given." }, 400);

  const { data: course } = await supabase
    .from("courses")
    .select("id, brand, title, starts_at, timezone, city, cancelled_at, host_name, host_email, host2_email")
    .eq("id", courseId)
    .maybeSingle();

  if (!course) return json({ error: "Course not found" }, 404);

  const plan = await cancelPlan(courseId);

  let refunded = 0;
  let emailed = 0;
  const problems = [];

  for (const person of plan) {
    // What really happened for this person, so their email, the host's
    // and the coaches' say only what is true (step 4C, 30 Nov 2026):
    // before, a refund that failed or could not be made still read
    // "has been refunded".
    person.refundedNow = 0;
    person.owedCents = person.stuckCents || 0;
    if (person.stuckCents) {
      problems.push(`${person.name}: ${formatMoney(person.stuckCents, person.currency)} was taken but has no Stripe payment reference, so it was not refunded. Refund it by hand.`);
    }
    // ---- refund what was taken ----------------------------
    for (const paymentId of person.refundIds) {
      const { data: pay } = await supabase
        .from("payments")
        .select("id, amount_cents, paid_cents, kind, status, charged_at, stripe_payment_intent_id, refunded_at, refunded_cents")
        .eq("id", paymentId)
        .single();

      // Checked again here, not just in the plan: two admins pressing
      // at once must not both issue the same refund, and a payment that
      // was never charged must never be refunded.
      if (!pay || pay.refunded_at || pay.status === "refunded") continue;
      if (!pay.charged_at || !pay.stripe_payment_intent_id) continue;

      try {
        const refund = await stripe.refunds.create({
          payment_intent: pay.stripe_payment_intent_id,
          ...seminarOnly(pay),
          reason: "requested_by_customer",
        });

        await supabase.from("payments").update({
          status: "refunded",
          refunded_at: new Date().toISOString(),
          refunded_cents: pay.amount_cents,
          stripe_refund_id: refund.id,
        }).eq("id", pay.id);

        refunded += pay.amount_cents;
        person.refundedNow += pay.amount_cents;
      } catch (err) {
        console.error("Refund failed for", person.name, err.message);
        problems.push(`${person.name}: the refund of ${formatMoney(pay.amount_cents, person.currency)} failed (${err.message}). Refund it by hand.`);
        person.owedCents += pay.amount_cents || 0;
      }
    }

    // ---- stop what was still to come ----------------------
    if (person.cancelIds.length) {
      const stop = await stopScheduled(person.cancelIds);
      problems.push(...stop.problems.map((p) => `${person.name}: ${p}`));
    }

    person.tee = await cancelTee(person.registration_id);
    if (person.tee?.problem) problems.push(`${person.name}: ${person.tee.problem}.`);

    await supabase
      .from("registrations")
      .update({ status: "cancelled", payment_status: person.refundedNow && !person.owedCents ? "refunded" : "pending" })
      .eq("id", person.registration_id);
  }

  // ---- tell everybody -------------------------------------
  const tz = safeZone(course.timezone);
  const when = longDate(course.starts_at, tz);

  for (const person of plan) {
    if (!person.email) continue;
    let ok = false;
    // their language first; the whole email in English if any line has no translation
    for (const L of tryLangs(siteLang(person.lang))) {
    const title = titleIn(course.title, L);
    const when = longDate(course.starts_at, tz, L);
    const back = person.refundedNow
      ? `${formatMoney(person.refundedNow, person.currency, L)} has been refunded to the card you paid with. It usually appears within five to ten working days.`
      : "";
    const owed = person.owedCents
      ? `${person.refundedNow ? "The other " : ""}${formatMoney(person.owedCents, person.currency, L)} could not be refunded automatically, so we are refunding it by hand. It will reach you within the next few days.`
      : "";
    // "If it has not appeared within a week" only when money is on its
    // way back: after "nothing to refund" it made no sense (Gus, 17 Dec).
    const money = [back, owed, teeWords(person.tee, L), person.hasOnline ? ONLINE_STAYS : ""].filter(Boolean).join("\n\n")
      || "Nothing was taken from your card, so there is nothing to refund.";

    const sentAs = await send({
      to: person.email,
      lang: L,
      keep: [title, course.title, (person.name || "").split(" ")[0]],
      subject: `${title} has been cancelled`,
      text:
`Hello ${(person.name || "there").split(" ")[0]},

I am very sorry. We have had to cancel ${title}, which was due to run on ${when}.

${reason ? reason + "\n\n" : `This is not a decision we wanted to make. There were not enough registrations to cover bringing a coach out to you, and running it anyway was not something we could do. That is on us rather than on you, and I know it does not make it any less annoying to read.\n\n`}WHAT HAPPENS WITH YOUR MONEY

${money}
${person.cancelCents && !person.hasOnline ? "\nAny payment still scheduled has been stopped, so nothing further will be taken from your card.\n" : ""}${(person.refundedNow || person.owedCents) ? "\nYou do not need to ask for it or chase it. If it has not appeared within a week, reply to this email and we will look into it.\n" : ""}
IF YOU STILL WANT TO DO THE COURSE

We would very much like you there. Reply to this email and we will find you a place on another date — and we will keep an eye out for anything running near you.

I am sorry too for any travel or time off you had already arranged around this. If that has cost you something, tell us and we will see what we can do.

Thank you for booking with us in the first place, and I hope we get another chance.

BirdBox Coaching
${OFFICE}`,
      brand: course.brand,
    });
      if (sentAs !== "missing") { ok = sentAs; break; }
    }
    if (ok) emailed++;
    if (ok) {
      await logEmail({
        courseId: course.id,
        registrationId: person.registration_id || null,
        kind: "cancelled",
        subject: `${course.title} has been cancelled`,
        body: "Sent automatically when the course was " +
              "cancelled.",
      });
    }
  }

  const anyOwed = plan.some((p) => p.owedCents > 0);
  if (problems.length) {
    await send({
      to: OFFICE,
      subject: `To do after cancelling ${course.title}`,
      text: `${course.title} was cancelled by ${me.full_name}. These did not go through and need doing by hand:\n\n` +
        problems.map((p) => "- " + p).join("\n") + `\n\n${SITE_URL}/portal/`,
      brand: course.brand,
    });
  }

  // ---- and the coaches ------------------------------------
  const { data: staffRows } = await supabase
    .from("course_staff")
    .select("staff ( full_name, email, active )")
    .eq("course_id", courseId);

  for (const row of staffRows || []) {
    const c = row.staff;
    if (!c || !c.active || !c.email) continue;
    await send({
      to: c.email,
      subject: `Cancelled: ${course.title}`,
      text:
`Hi ${(c.full_name || "there").split(" ")[0]},

${course.title} on ${when} has been cancelled by ${me.full_name}.

${plan.length} participant${plan.length === 1 ? " has" : "s have"} been emailed${anyOwed ? ", and refunds are being made" : " and refunded"}, and the host has been told.

If you had travel booked for this one, sort it out now rather than later, and put anything you cannot recover on your next invoice.

${SITE_URL}/portal/`,
      brand: course.brand,
    });
  }

  // ---- and the host ----------------------------------------
  // It is their gym and their diary. They were not being told at all.
  let hostEmailed = false;
  if (course.host_email) {
    hostEmailed = await send({
      to: course.host_email,
      cc: secondHost(course),
      subject: `${course.title} has been cancelled`,
      text:
`Hi ${(course.host_name || "there").split(" ")[0]},

Following our conversation, this is to confirm that ${course.title}, due to run at your gym on ${when}, has now been cancelled on our side.

${reason ? reason + "\n\n" : `As discussed, registrations did not reach the point where we could cover bringing a coach out to you.\n\n`}WHAT HAS BEEN DONE

${plan.length} participant${plan.length === 1 ? " has" : "s have"} been emailed ${anyOwed
  ? "and we are refunding everyone in full. Nobody"
  : "and refunded in full. Nobody is out of pocket and nobody"} will arrive on the day. You do not need to contact anyone.

The registration page has been taken down.

You can release the space and stand down whatever you had arranged.

WHAT WE WOULD LIKE NEXT

We would still very much like to come to you. If you are willing to host another date, tell us roughly when suits and we will work around you — and we will give it longer to fill next time.

Thank you for your patience with this one, and for having us in the first place.

BirdBox Coaching
${OFFICE}`,
      brand: course.brand,
    });

    if (hostEmailed) {
      await logEmail({
        courseId: course.id,
        kind: "cancelled_host",
        subject: `${course.title} has been cancelled`,
        body: `Confirmed to ${course.host_email} that the course was cancelled.`,
      });
    }
  }

  await supabase.from("courses").update({
    status: "cancelled",
    archived: true,
    cancelled_at: new Date().toISOString(),
    cancelled_by: me.id,
    cancel_reason: reason || null,
  }).eq("id", courseId);

  return json({
    cancelled: true,
    hostEmailed,
    emailed,
    refundedCents: refunded,
    people: plan.length,
    problems,
  });
}

// ---------------------------------------------------------------
// Cancel and refund ONE participant (not the whole course). Same refund
// mechanics and safety checks as cancel(), applied to a single person:
// refund what was actually charged, stop anything still scheduled, free
// their place, and email them. The course itself stays live.

async function refundRegistration({ courseId, registrationId, reason }, me) {
  if (!courseId || !registrationId) return json({ error: "A course and a participant are needed." }, 400);

  const { data: course } = await supabase
    .from("courses")
    .select("id, brand, title, starts_at, timezone, city")
    .eq("id", courseId)
    .maybeSingle();
  if (!course) return json({ error: "Course not found" }, 404);

  const { data: reg } = await supabase
    .from("registrations")
    .select("id, first_name, last_name, email, status, payment_status, currency, invoice_id, amount_paid_cents, site_language")
    .eq("id", registrationId)
    .eq("course_id", courseId)
    .maybeSingle();
  if (!reg) return json({ error: "Participant not found on this course" }, 404);
  if ((reg.status || "") === "cancelled" && reg.payment_status === "refunded") {
    return json({ error: "This participant has already been cancelled and refunded." }, 400);
  }

  // Same reasoning as cancelPlan(): charged_at is the fact about whether
  // money moved; status is only a label. Never refund what was not taken.
  const { data: pays } = await supabase
    .from("payments")
    .select("id, sequence, amount_cents, kind, status, charged_at, stripe_payment_intent_id, stripe_invoice_id, refunded_at")
    .eq("registration_id", reg.id);

  const rows = await fillMissingIntents(pays || []);
  const wasTaken = (p) => !!p.charged_at && p.status !== "refunded" && !p.refunded_at;
  const toRefund = rows.filter((p) => wasTaken(p) && p.stripe_payment_intent_id);
  const toCancel = rows.filter((p) => !p.charged_at && p.status !== "refunded" && p.status !== "cancelled");
  const stuck    = rows.filter((p) => wasTaken(p) && !p.stripe_payment_intent_id);

  let refunded = 0;
  const problems = [];

  for (const row of toRefund) {
    // Re-check at the moment of refunding, so two admins cannot double-refund.
    const { data: pay } = await supabase
      .from("payments")
      .select("id, amount_cents, paid_cents, kind, status, charged_at, stripe_payment_intent_id, refunded_at, refunded_cents")
      .eq("id", row.id)
      .single();
    if (!pay || pay.refunded_at || pay.status === "refunded") continue;
    if (!pay.charged_at || !pay.stripe_payment_intent_id) continue;

    try {
      const refund = await stripe.refunds.create({
        payment_intent: pay.stripe_payment_intent_id,
        ...seminarOnly(pay),
        reason: "requested_by_customer",
      });
      await supabase.from("payments").update({
        status: "refunded",
        refunded_at: new Date().toISOString(),
        refunded_cents: (pay.refunded_cents || 0) + refund.amount,
        stripe_refund_id: refund.id,
      }).eq("id", pay.id);
      refunded += refund.amount;
    } catch (err) {
      console.error("Refund failed for", reg.email, err.message);
      problems.push(`${reg.first_name || reg.email}: ${err.message}`);
    }
  }

  // Stop anything still scheduled so nothing further is taken.
  if (toCancel.length) {
    const stop = await stopScheduled(toCancel.map((p) => p.id));
    problems.push(...stop.problems);
  }

  // Paid through a portal invoice or payment plan rather than the
  // website checkout: refund from those Stripe payments, and on a
  // one-place plan stop every instalment not yet taken.
  let planStopped = 0;
  if (reg.invoice_id) {
    const r = await refundInvoiceShare(reg);
    refunded += r.refunded;
    planStopped = r.stopped;
    problems.push(...r.problems);
  }

  // Charged but with no Stripe reference — cannot refund automatically.
  if (stuck.length) {
    const stuckCents = stuck.reduce((n, p) => n + (p.amount_cents || 0), 0);
    problems.push(`${formatMoney(stuckCents, reg.currency || "EUR")} was taken but has no Stripe reference — refund it by hand in Stripe.`);
  }

  const tee = await cancelTee(reg.id);
  if (tee?.problem) problems.push(tee.problem);

  // Free their place and set the record.
  await supabase.from("registrations")
    .update({ status: "cancelled", payment_status: refunded ? "refunded" : "pending" })
    .eq("id", reg.id);

  // ---- tell the participant ----
  const tz = safeZone(course.timezone);
  const currency = reg.currency || "EUR";

  let emailed = false;
  if (reg.email) {
    // their language first; the whole email in English if any line has no translation
    for (const L of tryLangs(siteLang(reg.site_language))) {
    const title = titleIn(course.title, L);
    const when = longDate(course.starts_at, tz, L);
    const moneyLine = refunded
      ? `${formatMoney(refunded, currency, L)} has been refunded to the card you paid with. It usually appears within five to ten working days.`
      : "There was nothing to refund on your registration.";
    const sentAs = await send({
      to: reg.email,
      lang: L,
      keep: [title, course.title, reg.first_name],
      subject: `Your place on ${title} has been cancelled`,
      text:
`Hello ${(reg.first_name || "there")},

Your place on ${title}, due to run on ${when}, has been cancelled.

${reason ? reason + "\n\n" : ""}WHAT HAPPENS WITH YOUR MONEY

${moneyLine}
${teeWords(tee, L) ? "\n" + teeWords(tee, L) + "\n" : ""}${rows.some((p) => p.kind === BOTH) ? "\n" + ONLINE_STAYS + "\n" : toCancel.length || planStopped ? "\nAny payment still scheduled has been stopped, so nothing further will be taken from your card.\n" : ""}
If anything here is not what you expected, just reply to this email and we will sort it out.

BirdBox Coaching
${OFFICE}`,
      brand: course.brand,
    });
      if (sentAs !== "missing") { emailed = sentAs; break; }
    }
    if (emailed) {
      await logEmail({
        courseId: course.id,
        registrationId: reg.id,
        kind: "cancelled",
        subject: `Your place on ${course.title} has been cancelled`,
        body: `Single participant cancelled and refunded by ${me.full_name}.`,
      });
    }
  }

  return json({
    cancelled: true,
    emailed,
    refundedCents: refunded,
    problems,
  });
}

// ---------------------------------------------------------------
// part of the money back, place kept
// ---------------------------------------------------------------
// A discount given after they paid (they booked before an offer, say).
// Refunds part of what their card paid, keeps their place, takes it off
// what they are recorded as having paid, notes it on their card, and
// emails them. Website card payments only; anything else is done by
// hand in Stripe.

async function partialRefund({ courseId, registrationId, percent, amount, reason }, me) {
  const { data: course } = await supabase
    .from("courses").select("id, brand, title").eq("id", courseId).maybeSingle();
  if (!course) return json({ error: "Course not found" }, 404);
  const { data: reg } = await supabase
    .from("registrations")
    .select("id, first_name, last_name, email, status, currency, amount_paid_cents, site_language")
    .eq("id", registrationId).eq("course_id", courseId).maybeSingle();
  if (!reg) return json({ error: "Participant not found on this course" }, 404);

  const { data: pays } = await supabase
    .from("payments")
    .select("id, sequence, amount_cents, status, charged_at, stripe_payment_intent_id, stripe_invoice_id, refunded_at, refunded_cents")
    .eq("registration_id", reg.id)
    .order("sequence", { ascending: false });
  await fillMissingIntents(pays);
  const takenRows = (pays || []).filter((p) => p.charged_at && p.stripe_payment_intent_id && !p.refunded_at && p.status !== "refunded");
  const left = (p) => (p.amount_cents || 0) - (p.refunded_cents || 0);
  const paid = takenRows.reduce((n, p) => n + left(p), 0);
  if (!paid) return json({ error: "There is no card payment on the website to refund from. Do it by hand in Stripe." }, 400);

  const pct = Number(percent);
  const want = pct > 0 ? Math.round(paid * pct / 100) : Math.round(Number(amount) * 100);
  if (!(want > 0)) return json({ error: "Enter a percentage or an amount." }, 400);
  if (want >= paid) return json({ error: "That is all of it. Use Refund & cancel for a full refund." }, 400);

  let toGo = want;
  let done = 0;
  const problems = [];
  for (const p of takenRows) {
    if (toGo <= 0) break;
    const amt = Math.min(toGo, left(p));
    if (amt <= 0) continue;
    try {
      const refund = await stripe.refunds.create({
        payment_intent: p.stripe_payment_intent_id,
        amount: amt,
        reason: "requested_by_customer",
        metadata: { registration_id: reg.id, kind: "partial_refund" },
      });
      await supabase.from("payments").update({
        refunded_cents: (p.refunded_cents || 0) + refund.amount,
        stripe_refund_id: refund.id,
      }).eq("id", p.id);
      done += refund.amount;
      toGo -= refund.amount;
    } catch (err) {
      console.error("Partial refund failed", reg.email, err.message);
      problems.push(err.message);
      break;
    }
  }
  if (!done) return json({ error: "Stripe did not refund it: " + (problems[0] || "unknown error") }, 502);

  const currency = reg.currency || "EUR";
  const label = pct > 0 ? `${pct}% (${formatMoney(done, currency)})` : formatMoney(done, currency);
  await supabase.from("registrations")
    .update({ amount_paid_cents: Math.max(0, (reg.amount_paid_cents || 0) - done) })
    .eq("id", reg.id);
  await supabase.from("participant_notes").insert({
    course_id: course.id, registration_id: reg.id, staff_id: me.id,
    body: `Refunded ${label} to their card${reason ? " — " + reason : ""}. Place kept.`,
  });

  let emailed = false;
  if (reg.email) {
    // their language first; the whole email in English if any line has no translation
    for (const L of tryLangs(siteLang(reg.site_language))) {
    const title = titleIn(course.title, L);
    const sentAs = await send({
      to: reg.email,
      lang: L,
      keep: [title, course.title, reg.first_name],
      subject: `A refund on your place on ${title}`,
      text:
`Hello ${reg.first_name || "there"},

${reason ? reason + "\n\n" : ""}We have refunded ${formatMoney(done, currency, L)} to the card you paid with for ${title}. It usually appears within five to ten working days.

Your place is unchanged — nothing else to do.

Any questions, just reply to this email.

BirdBox Coaching
${OFFICE}`,
      brand: course.brand,
    });
      if (sentAs !== "missing") { emailed = sentAs; break; }
    }
  }

  return json({ refundedCents: done, currency, emailed, problems });
}

// ---------------------------------------------------------------

// The Stripe payment behind an invoice. Where it lives depends on the
// Stripe API version, so each place is tried in turn.
// Balances and monthly payments from website bookings whose money may
// have arrived without being recorded. Until the webhook was fixed,
// none of them were — so this asks Stripe about each one that is due
// and records the ones it has been paid. Safe to run again: a payment
// is only ever counted once (see recordInstalmentPaid).
//
// Works in small batches so it fits inside a function's time limit;
// the portal keeps calling with the returned cursor until it is done.
async function reconcilePayments(b) {
  const BATCH = 15;
  let q = supabase
    .from("payments")
    .select("id, stripe_invoice_id, stripe_payment_intent_id, refunded_at")
    .gt("sequence", 1)
    .not("stripe_invoice_id", "is", null)
    // not yet recorded, or recorded without its Stripe reference
    .or("paid_cents.is.null,stripe_payment_intent_id.is.null")
    .in("status", ["pending", "failed", "paid"])
    .lte("due_date", new Date().toISOString().slice(0, 10))
    .order("id")
    .limit(BATCH);
  if (b.after) q = q.gt("id", b.after);
  const { data: rows, error } = await q;
  if (error) return json({ error: error.message }, 500);

  const out = { checked: 0, recorded: 0, recorded_cents: 0, unpaid: 0, refs_fixed: 0, problems: [] };
  for (const row of rows || []) {
    out.checked++;
    try {
      const inv = await stripe.invoices.retrieve(row.stripe_invoice_id);
      if (inv.status === "paid") {
        const r = await recordInstalmentPaid(inv);
        if (r.recorded) { out.recorded++; out.recorded_cents += r.amount; }
        // Paid before the reference fix: save the Stripe payment so a
        // refund can find it.
        if (!r.recorded && !row.stripe_payment_intent_id && !row.refunded_at) {
          const pi = await invoiceIntent(inv);
          if (pi) {
            await supabase.from("payments").update({ stripe_payment_intent_id: pi }).eq("id", row.id);
            out.refs_fixed++;
          }
        }
      } else {
        out.unpaid++;
      }
    } catch (err) {
      out.problems.push(`${row.stripe_invoice_id}: ${err.message}`);
    }
  }

  const done = (rows || []).length < BATCH;
  return json({ ...out, done, next: done ? null : rows[rows.length - 1].id });
}

// Stops balances and monthly payments that have not been taken yet.
// Each one is a Stripe invoice set to charge itself on its date, so
// marking the row cancelled is not enough on its own — the invoice is
// deleted (still a draft) or voided (already finalised) first, and the
// row is only marked cancelled once Stripe has let go of it. One that
// Stripe has already charged is recorded as paid instead, and flagged,
// because that money will need refunding by hand.
// In the email to somebody whose seminar is cancelled, when they added the
// online course to that booking: what they get back is the seminar's part.
const ONLINE_STAYS = "Your online course is separate from the seminar. It stays open in your account, and any monthly payments left on it carry on as agreed.";

// The tee they bought with it: refunded too unless it has gone to print
// (netlify/lib/tee.mjs cancelTee). Said on its own line in the email.
const teeWords = (t, L) => !t ? "" : t.refunded
  ? `We have also refunded the ${formatMoney(t.refunded, t.currency, L)} you paid for your tee and its postage.`
  : t.printing ? "Your tee had already gone to print, so it will still be sent to you." : "";

// A card payment that also paid for the online course or a tee added at
// booking: give back the seminar's part only (lib/online-bolt-on.mjs, tee.mjs).
function seminarOnly(pay) {
  if (pay.kind !== BOTH && pay.kind !== WITH_TEE) return {};
  return { amount: (pay.paid_cents ?? pay.amount_cents ?? 0) - (pay.refunded_cents || 0) };
}

async function stopScheduled(paymentIds) {
  const problems = [];
  const { data: rows, error } = await supabase
    .from("payments")
    .select("id, sequence, kind, stripe_invoice_id")
    .in("id", paymentIds);
  if (error) return { problems: [`could not stop the balance — ${error.message}`] };

  const stopped = [];
  for (const row of rows || []) {
    if (!row.stripe_invoice_id) { stopped.push(row.id); continue; }
    try {
      const inv = await stripe.invoices.retrieve(row.stripe_invoice_id);
      if (inv.status === "paid") {
        await recordInstalmentPaid(inv);
        problems.push(`payment ${row.sequence} had already been taken by Stripe — refund it by hand in Stripe${row.kind === BOTH ? " (only the seminar's part: it also paid for their online course)" : ""}`);
        continue;
      }
      // shared with their online course, which carries on without the seminar
      if (inv.metadata?.pays_for === BOTH) await keepOnlineOnly(inv);
      else if (inv.status === "draft") await stripe.invoices.del(inv.id);
      else if (inv.status === "open") await stripe.invoices.voidInvoice(inv.id);
      stopped.push(row.id);
    } catch (err) {
      problems.push(`payment ${row.sequence} could not be stopped in Stripe — ${err.message}`);
    }
  }

  if (stopped.length) {
    const { error: upErr } = await supabase
      .from("payments").update({ status: "cancelled" }).in("id", stopped);
    if (upErr) problems.push(`could not mark the balance stopped — ${upErr.message}`);
  }
  return { problems };
}

async function invoicePaymentIntent(invoiceId) {
  const inv = await stripe.invoices.retrieve(invoiceId);
  const direct = inv.payment_intent;
  if (direct) return typeof direct === "string" ? direct : direct.id;
  try {
    const list = await stripe.invoicePayments.list({ invoice: invoiceId, limit: 5 });
    for (const p of list.data || []) {
      const pi = p.payment && p.payment.payment_intent;
      if (pi) return typeof pi === "string" ? pi : pi.id;
    }
  } catch (_) { /* older API without invoice payments */ }
  return null;
}

async function refundInvoiceShare(reg) {
  const out = { refunded: 0, stopped: 0, problems: [] };
  const { data: inv } = await supabase
    .from("invoices")
    .select("id, kind, places, plan_state, schedule, checkout_session_id, stripe_invoice_id, status")
    .eq("id", reg.invoice_id).maybeSingle();
  if (!inv) return out;

  const sole = inv.places === 1;
  const isPlan = inv.kind === "plan";

  // Every Stripe payment behind this invoice, newest first, so a part
  // refund comes off the latest money.
  const intents = [];
  try {
    if (isPlan) {
      const paid = (inv.schedule || []).filter((x) => x.kind !== "deposit" && x.status === "paid" && x.stripe_invoice_id);
      for (const x of paid.reverse()) {
        const pi = await invoicePaymentIntent(x.stripe_invoice_id);
        if (pi) intents.push(pi);
      }
      if (inv.checkout_session_id) {
        const sess = await stripe.checkout.sessions.retrieve(inv.checkout_session_id);
        const pi = sess.payment_intent;
        if (pi) intents.push(typeof pi === "string" ? pi : pi.id);
      }
    } else if (inv.stripe_invoice_id) {
      const pi = await invoicePaymentIntent(inv.stripe_invoice_id);
      if (pi) intents.push(pi);
    }
  } catch (err) {
    out.problems.push("could not read the Stripe payments — " + err.message);
  }

  // One place: everything they paid. Several places: this person's
  // share only, since the rest belongs to the other people on it.
  let want = sole ? Infinity : (reg.amount_paid_cents || 0);
  for (const id of intents) {
    if (want <= 0) break;
    try {
      const pi = await stripe.paymentIntents.retrieve(id, { expand: ["latest_charge"] });
      const ch = pi.latest_charge;
      const refundable = ch && typeof ch === "object" ? ch.amount - (ch.amount_refunded || 0) : pi.amount_received;
      const amount = Math.min(refundable, want);
      if (amount <= 0) continue;
      await stripe.refunds.create({ payment_intent: id, amount, reason: "requested_by_customer" });
      out.refunded += amount;
      want -= amount;
    } catch (err) {
      out.problems.push("refund failed — " + err.message);
    }
  }
  if (!intents.length && (reg.amount_paid_cents || 0) > 0) {
    out.problems.push("no Stripe payment found for this invoice — refund it by hand in Stripe.");
  }

  // A one-place plan belongs to this person alone, so its remaining
  // instalments stop with them. A group plan carries on for the others.
  if (isPlan && sole && ["awaiting_deposit", "active", "failed"].includes(inv.plan_state)) {
    const schedule = (inv.schedule || []).map((x) => ({ ...x }));
    for (const item of schedule) {
      if (item.kind === "deposit" || item.status === "paid") continue;
      if (item.stripe_invoice_id) {
        try {
          const si = await stripe.invoices.retrieve(item.stripe_invoice_id);
          if (si.status === "paid") continue;
          if (si.status === "draft") await stripe.invoices.del(si.id);
          else if (si.status === "open") await stripe.invoices.voidInvoice(si.id);
          out.stopped++;
        } catch (err) {
          out.problems.push(`instalment ${item.n} could not be stopped — ${err.message}`);
          continue;
        }
      }
      item.status = "cancelled";
    }
    await supabase.from("invoices").update({ plan_state: "cancelled", schedule }).eq("id", inv.id);
  } else if (isPlan && !sole && ["active", "failed"].includes(inv.plan_state)) {
    out.problems.push("this person was on a group payment plan, which carries on for the others — adjust it in Participant invoices if needed.");
  }

  await supabase.from("registrations")
    .update({ payment_overdue_at: null, payment_overdue_note: null })
    .eq("id", reg.id);
  return out;
}

// "Saturday 13 February 2027" / "sábado, 13 de febrero de 2027"
function longDate(iso, tz, lang = "en") {
  return new Date(iso).toLocaleDateString(lang === "en" ? "en-GB" : lang, {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: tz,
  });
}

function shortTime(iso, tz) {
  return new Date(iso).toLocaleTimeString("en-GB", {
    hour: "2-digit", minute: "2-digit", timeZone: tz,
  });
}

// "TCC Level 1 — Sevilla" -> "TCC Level 1 — Sevilla" (Level kept since 17 Dec 2026)
function titleIn(title, lang) {
  return levelIn(title, lang);
}

function formatMoney(cents, currency, lang = "en") {
  try {
    return new Intl.NumberFormat(lang === "en" ? "en-GB" : lang, {
      style: "currency", currency: (currency || "EUR").toUpperCase(),
      maximumFractionDigits: 2,
    }).format((cents || 0) / 100);
  } catch (e) { return ((cents || 0) / 100).toFixed(2); }
}

function safeZone(tz) {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz || "UTC" });
    return tz || "UTC";
  } catch (e) { return "UTC"; }
}

// ---------------------------------------------------------------
// how the email looks
// ---------------------------------------------------------------

// The marks are black lettering on transparent, so they sit on a
// white band under the dark strip rather than on it. SITE_URL is
// declared at the top of the file — an email cannot resolve a
// relative path, so the images need that absolute origin.
const BRAND_MARKS = {
  tcc:     { file: "tcc.png",     alt: "The Coaches Course" },
  tgc:     { file: "tgc.png",     alt: "The Gymnastics Course" },
  tec:     { file: "tec.png",     alt: "The Endurance Course" },
  twc:     { file: "twc.png",     alt: "The Weightlifting Course" },
  birdbox: { file: "birdBox.png", alt: "BirdBox Coaching" },
};

function brandMark(brand) {
  return BRAND_MARKS[String(brand || "").toLowerCase()] || BRAND_MARKS.birdbox;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// This email went out as plain text only, which cost it twice over.
// The section titles sat flat among the paragraphs, and a bare URL on
// its own line was left for the mail client to guess the end of — it
// guessed wrong and swallowed the first word of the next paragraph
// into the link.
//
// The copy already carries its own structure: ALL CAPS lines are
// headings, hyphens are list items, a line that is only a URL is a
// link. Reading that back out means nobody has to rewrite anything.
function bodyToHtml(text) {
  const blocks = String(text).split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const out = [];

  const para = (html) =>
    `<p style="margin:0 0 16px;font-size:16px;line-height:1.65;color:#16181b">${html}</p>`;

  // A URL anywhere in a line becomes a real anchor, so its boundary
  // is explicit rather than something the client works out.
  const linkify = (line) =>
    escapeHtml(line).replace(
      /(https?:\/\/[^\s<]+?)(?=[.,;:)]?(?:\s|$))/g,
      (url) => `<a href="${url}" style="color:#2f7fd0">${url}</a>`
    );

  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);

    if (lines.every((l) => /^[-•]\s+/.test(l))) {
      out.push(
        '<ul style="margin:0 0 16px;padding-left:1.2rem;font-size:16px;' +
        'line-height:1.65;color:#16181b">' +
        lines.map((l) =>
          `<li style="margin:0 0 6px">${linkify(l.replace(/^[-•]\s+/, ""))}</li>`
        ).join("") +
        "</ul>"
      );
      continue;
    }

    for (const line of lines) {
      // A short line in capitals is a section title. A long one is a
      // sentence somebody happened to shout.
      const isHeading =
        line.length <= 60 &&
        /[A-Z]/.test(line) &&
        line === line.toUpperCase() &&
        !/^[-•]/.test(line) &&
        !/^https?:\/\//i.test(line);

      if (isHeading) {
        out.push(
          '<p style="margin:26px 0 8px;font-size:12px;letter-spacing:0.12em;' +
          'text-transform:uppercase;font-weight:700;color:#16181b">' +
          escapeHtml(line) + "</p>"
        );
        continue;
      }

      // A line that is nothing but a link gets room of its own, which
      // is what a host is going to copy and share.
      if (/^https?:\/\/\S+$/i.test(line)) {
        const url = escapeHtml(line);
        out.push(
          '<p style="margin:0 0 16px;font-size:16px;line-height:1.5;word-break:break-all">' +
          `<a href="${url}" style="color:#2f7fd0">${url}</a></p>`
        );
        continue;
      }

      if (/^[-•]\s+/.test(line)) {
        out.push(
          '<p style="margin:0 0 6px 1.2rem;font-size:16px;line-height:1.65;' +
          'color:#16181b">' + linkify(line.replace(/^[-•]\s+/, "")) + "</p>"
        );
        continue;
      }

      out.push(para(linkify(line)));
    }
  }

  return out.join("");
}

function emailHtml(text, brand) {
  const mark = brandMark(brand);

  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#f4f3f0">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3f0">
    <tr><td align="center" style="padding:32px 16px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
             style="max-width:600px;background:#ffffff;border:1px solid #e0ddd7;border-radius:6px">
        <tr><td style="padding:14px 28px;background:#0d0e10;border-radius:5px 5px 0 0">
          <span style="font-size:11px;letter-spacing:3px;text-transform:uppercase;color:#9aa1a9;
                       font-family:Helvetica,Arial,sans-serif">BirdBox Coaching</span>
        </td></tr>
        <tr><td align="left" style="padding:20px 28px;background:#ffffff;
                   border-bottom:1px solid #e0ddd7">
          <img src="${SITE_URL}/brand/${mark.file}" alt="${escapeHtml(mark.alt)}"
               height="46" style="height:46px;width:auto;display:block;border:0;outline:none;
               text-decoration:none;-ms-interpolation-mode:bicubic">
        </td></tr>
        <tr><td style="padding:28px;font-family:Helvetica,Arial,sans-serif">${bodyToHtml(text)}</td></tr>
        <tr><td style="padding:18px 28px;border-top:1px solid #e0ddd7;
                       font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:#6c7178">
          BirdBox Coaching Limited · 19 Baggot Street Lower, Dublin 2, D02 X658, Ireland
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

// Written after the fact so a failed send is not recorded as a
// success. registration_id set means one participant; null means the
// host or the team.
async function logEmail({ courseId, registrationId, kind, subject, body }) {
  const { error } = await supabase.from("course_emails").insert({
    course_id: courseId,
    registration_id: registrationId || null,
    kind,
    subject,
    body,
    status: "sent",
    sent_at: new Date().toISOString(),
  });
  if (error) console.error("Could not record the", kind, "email:", error.message);
}

async function send({ to, cc = [], subject, text, brand, lang = "en", keep = [] }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) { console.warn("No Resend key; nothing sent to", to); return false; }

  // In the language they booked in (14 Dec 2026). If any line has no
  // translation yet (a reason typed in the portal, say), the English
  // email goes instead and the office is told which lines to add.
  if (siteLang(lang) !== "en") {
    const out = localise({ subject, text }, lang, keep);
    if (out.missing.length) {
      await officeNote(`${langName(lang)} email sent in English: ${subject}`,
        `The email to ${to} went out in English because these lines have no ${langName(lang)} yet (add them to i18n/${lang}.json):\n\n` + out.missing.join("\n"));
      return "missing"; // the caller sends it again, built in English
    }
    subject = out.subject;
    text = out.text;
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: `BirdBox Coaching <${FROM}>`,
        to: [to],
        ...(cc.length ? { cc } : {}),
        reply_to: OFFICE,
        subject,
        text,
        html: emailHtml(text, brand),
      }),
    });
    if (!res.ok) {
      console.error("Resend rejected mail to", to, await res.text());
      return false;
    }
    return true;
  } catch (err) {
    console.error("Could not send to", to, err.message);
    return false;
  }
}

// The languages to try, in order: theirs, then English.
function tryLangs(lang) {
  return lang === "en" ? ["en"] : [lang, "en"];
}

async function officeNote(subject, text) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return;
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `BirdBox Coaching <${FROM}>`, to: [OFFICE], subject: "[BirdBox] " + subject, text }),
    });
  } catch (err) { console.error("Could not tell the office:", err.message); }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default watch("course-admin", __watched);
