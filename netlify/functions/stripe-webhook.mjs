// netlify/functions/stripe-webhook.mjs
//
// Stripe calls this after a payment. It is the ONLY thing that writes
// registrations, and it uses the service key to do it.
//
// On a deposit it also creates the invoice for the balance, dated
// BALANCE_DAYS_BEFORE the course. Stripe finalises and charges that
// invoice on the day, retries failures on its own schedule, and
// emails the customer a hosted link to fix a dead card. Nothing here
// runs on a timer.
//
// It also sends the participant their confirmation email, but only
// for TCC and TGC. Anything else — TEC, TWC —
// sends nothing, because the schedule and kit list below are only
// true for those two. Widen SENDS_CONFIRMATION when the copy for the
// others exists, not before.
//
// Where a course grants a free online course, the participant is
// also enrolled in LearnWorlds before the confirmation goes out, so
// the LearnWorlds emails land first and ours can refer to them.
//
// It also notices when somebody tries to register and does not get
// through — a declined card, or a checkout they walked away from.
// Those are written to abandoned_checkouts, and a separate hourly
// function offers them a hand an hour later if they have not come
// back on their own. Most of them do come back when asked.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { LANGUAGES } from "../../i18n/core.js"; // the website's translated languages
import { isMentorshipApply, onMentorshipCardSaved } from "../lib/mentorship-apply.mjs";
import { isMentorshipCall, confirmBooked, isMentorshipSub, onSubscriptionConfirmed, mentorshipSubMeta, onSubscriptionPaymentFailed } from "../lib/mentorship-flow.mjs";
import Stripe from "stripe";
import { readFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { grantOnlineCourse, learnStartLink } from "./learnworlds.mjs";
import { addPlace } from "./invoice-admin.mjs";
import { isOnlineInvoice, onOnlineInvoicePaid, onOnlineInvoiceOverdue } from "./online-invoice.mjs";
import { isOnlineSale, onOnlineSaleCompleted, onlinePlanMeta, onOnlinePlanFailed } from "./online-checkout.mjs";
import { readBoltOn, onlineShare, completeBoltOn, addOnlineLine, bothMetadata, seminarShare, isOnlineInstalment, onOnlineInstalmentFailed, BOTH } from "../lib/online-bolt-on.mjs";
import { isGiftSale, onGiftSaleCompleted, redeemCard } from "../lib/gift-cards.mjs";
import { readTee, teeShare, completeTee, WITH_TEE } from "../lib/tee.mjs";
import { bookingEarnsHoodie } from "../lib/hoodie.mjs";
import { learnerHistory, welcomeBack } from "../lib/learner-history.mjs";
import { localise, siteLang, langName } from "../lib/email-lang.mjs";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

const ALERT_EMAIL = "info@birdboxcoaching.com";
const REPLY_TO = "info@birdboxcoaching.com";

// Change this one line when the custom domain goes live.
const SITE_URL = process.env.SITE_URL || "https://warm-beijinho-9a5b1c.netlify.app";

// Brands whose confirmation copy has been written and approved.
const SENDS_CONFIRMATION = ["tcc", "tgc"];

// Where participants log in to their online courses.
const LMS_URL = "https://www.birdboxacademy.com";

// Must match the BRAND table in c/index.html. The email is branded
// to the course, not to whichever brand was written first.
// The course logo at the top of the confirmation (Nathan, 20 Nov 2026),
// attached to the email (cid:logo) so it shows even where a mail app holds
// back pictures from websites. Files are bundled with the functions
// (netlify.toml included_files = brand/email/**).
// the full course name logos, as on the website tees (Nathan, 20 Nov 2026)
const CONFIRM_LOGO = { tgc: "tgc-full-logo.png", tcc: "tcc-full-logo.png" };
const confirmLogoCache = {};
async function confirmLogo(brandKey) {
  const file = CONFIRM_LOGO[brandKey];
  if (!file) return null;
  if (!(file in confirmLogoCache)) {
    try {
      const buf = await readFile(`brand/email/${file}`);
      confirmLogoCache[file] = { filename: file, content: buf.toString("base64"), content_id: "logo" };
    } catch (err) {
      console.error("Could not read confirmation logo", file, err.message);
      confirmLogoCache[file] = null;
    }
  }
  return confirmLogoCache[file];
}

const BRAND = {
  tcc: { name: "The Coaches Course",       colour: "#2f7fd0" },
  tgc: { name: "The Gymnastics Course",    colour: "#9e2029" },
  tec: { name: "The Endurance Course",     colour: "#1c6b3f" },
  twc: { name: "The Weightlifting Course", colour: "#e8a317" },
};

// a checkout, invoice or payment the athlete app created, by its label
// on the object itself or on the subscription it belongs to
export function fromTrainApp(obj) {
  const app = (m) => m && m.app === "birdbox-train";
  return !!obj && (app(obj.metadata)
    || app(obj.subscription_details?.metadata)
    || app(obj.parent?.subscription_details?.metadata));
}

const __watched = async (req) => {
  const signature = req.headers.get("stripe-signature");
  const rawBody = await req.text(); // must be the raw string, not parsed JSON

  let event;
  try {
    event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error("Bad webhook signature:", err.message);
    return new Response("Invalid signature", { status: 400 });
  }

  // The athlete app (BirdBox Train) shares this Stripe account and labels
  // everything it creates with metadata.app = "birdbox-train". Its
  // programming and block payments are handled by the app's own webhook,
  // so they never reach the seminar booking code below (31 Oct 2026).
  if (fromTrainApp(event.data.object)) {
    return new Response("ok", { status: 200 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
        await rememberLanguage(event.data.object);
        await onCheckoutCompleted(event.data.object);
        break;
      case "invoice.paid":
        await onInvoicePaid(event.data.object);
        break;
      case "invoice.payment_failed":
        await onInvoiceFailed(event.data.object);
        break;
      case "invoice.marked_uncollectible":
      case "invoice.overdue":
        await onInvoiceGivenUp(event.data.object);
        break;
      case "checkout.session.expired":
        // A payment-plan deposit page left unpaid is not an abandoned
        // booking — the payer can open their plan link again.
        if (event.data.object.metadata?.kind === "plan_deposit") break;
        // A mentorship pre-registration left before saving a card is not a booking.
        if (isMentorshipApply(event.data.object)) break;
        await onCheckoutAbandoned(event.data.object);
        break;
      case "payment_intent.payment_failed":
        if (event.data.object.metadata?.kind === "plan_deposit") break;
        await onPaymentFailed(event.data.object);
        break;
      default:
        break; // ignore everything else
    }
    return new Response("ok", { status: 200 });
  } catch (err) {
    console.error("Webhook handler error:", event.type, err);
    // 500 makes Stripe retry — right for transient failures
    return new Response("error", { status: 500 });
  }
};

// ---------------------------------------------------------------
// the language Stripe writes to them in
// ---------------------------------------------------------------
// Somebody who booked on the Spanish website gets Stripe's own emails
// (a card that failed, update your card) and invoice PDFs in Spanish
// too (Nathan, 14 Dec 2026). Mentorship is left as it is: its sign-up
// sets the customer to English on purpose. Never stops the booking.
async function rememberLanguage(session) {
  try {
    const lang = session?.metadata?.site_language;
    const customer = typeof session?.customer === "string" ? session.customer : session?.customer?.id;
    if (!customer || !LANGUAGES.includes(lang) || isMentorshipApply(session)) return;
    await stripe.customers.update(customer, { preferred_locales: [{ "zh-tw": "zh-TW", "zh-cn": "zh" }[lang] || lang, "en"] });
  } catch (err) {
    console.error("Could not set the Stripe language for", session?.id, err.message);
  }
}

// ---------------------------------------------------------------
// an old balance split into monthly payments (payment link)
// ---------------------------------------------------------------
// The first payment is taken at checkout; the rest are monthly. Ends
// half a month after the last payment is due, so exactly N are taken
// (the same rule as the online course plans).
async function onBalanceDebtPlan(session) {
  const n = parseInt(session.metadata?.payments, 10);
  if (!session.subscription || !(n >= 1 && n <= 12)) {
    console.log("Balance plan without a subscription or count, nothing to set", { session: session.id });
    // Without the count, Stripe would keep charging past the last payment
    // (step 4C, 30 Nov 2026).
    await alert("Balance plan has no end date",
      `${session.customer_details?.email || "Someone"} started monthly payments for an old balance (Stripe checkout ${session.id}), ` +
      `but the payment link did not say how many payments (${session.metadata?.payments || "none"}), so no end date was set. ` +
      `Set the end date on the subscription in Stripe, or it will keep charging.`);
    return;
  }
  const sub = await stripe.subscriptions.retrieve(session.subscription);
  if (sub.cancel_at) return;
  const end = new Date(sub.start_date * 1000);
  end.setUTCMonth(end.getUTCMonth() + n - 1);
  end.setUTCDate(end.getUTCDate() + 15);
  await stripe.subscriptions.update(sub.id, {
    cancel_at: Math.floor(end.getTime() / 1000),
    proration_behavior: "none",
  });
  console.log("Balance plan set to end after", n, "payments", { subscription: sub.id });
}

// ---------------------------------------------------------------
// a purchase completed
// ---------------------------------------------------------------
async function onCheckoutCompleted(session) {
  // BirdBox Mentorship pre-registration: a card saved, nothing charged
  // (mode "setup"). Lives in netlify/lib/mentorship-apply.mjs.
  if (isMentorshipApply(session)) {
    await onMentorshipCardSaved(session);
    return;
  }

  // BirdBox Mentorship subscription confirmed in Learn (mentorship-flow.mjs)
  if (isMentorshipSub(session)) {
    await onSubscriptionConfirmed(session);
    return;
  }

  // A gift card bought on /gift/: issue it and email it. It creates
  // no registration. Lives in netlify/lib/gift-cards.mjs.
  if (isGiftSale(session)) {
    await onGiftSaleCompleted(session);
    return;
  }

  // The online course bought on our own sales page: enrol them in
  // LearnWorlds and email them. Lives in online-checkout.mjs.
  if (isOnlineSale(session)) {
    await onOnlineSaleCompleted(session);
    return;
  }

  // An old seminar balance split into monthly payments through a
  // Stripe payment link (metadata kind "balance_debt", payments N).
  // It is not a booking, so it must never reach the booking code
  // below; the plan is set to end by itself after N payments.
  if (session.metadata?.kind === "balance_debt") {
    await onBalanceDebtPlan(session);
    return;
  }

  // A payment-plan deposit from the portal. It creates nobody — the
  // payer names people afterwards — so it must never reach the
  // website booking code below.
  if (session.metadata?.kind === "plan_deposit") {
    await onPlanDepositPaid(session);
    return;
  }
  const full = await stripe.checkout.sessions.retrieve(session.id, {
    expand: ["customer_details", "payment_intent"],
  });

  const details = full.customer_details || {};
  const meta = full.metadata || {};

  // participant name comes from the explicit checkout fields.
  // Fall back to splitting the billing name only if they are missing.
  const field = (key) =>
    full.custom_fields?.find((f) => f.key === key)?.text?.value?.trim();

  // Dropdown answers live somewhere different from text answers.
  const choice = (key) =>
    full.custom_fields?.find((f) => f.key === key)?.dropdown?.value || null;

  const [billingFirst, ...billingRest] = (details.name || "").trim().split(" ");
  // A BirdBox Learn pass booking is in the name and email on their record
  const firstName = meta.locked_first || field("firstname") || billingFirst || "—";
  const lastName = meta.locked_last || field("lastname") || billingRest.join(" ") || "—";

  // Which language they chose for their free online course.
  const onlineLanguage = choice("lwlanguage");

  // Stripe reports the consent tick back on the session.
  const accepted = full.consent?.terms_of_service === "accepted";
  const signedAt = accepted ? new Date(full.created * 1000).toISOString() : null;

  const option = meta.payment_option || "full";
  const balanceCents = Number(meta.balance_cents || 0);
  const discountCents = Number(meta.discount_cents || 0);
  const discountCode = meta.discount_code || null;

  // A deposit is not full payment — the balance is still owed.
  const paymentStatus = option === "deposit" || option === "plan" ? "deposit_paid" : "paid_in_full";

  // The online course added to the same payment (online-bolt-on.mjs).
  // Everything about the seminar below uses seminarPaid, never
  // full.amount_total, which would count the online course as seminar money.
  const bolt = readBoltOn(meta);
  const boltShare = bolt ? await onlineShare(full) : null;
  // and the seminar's tee (lib/tee.mjs)
  const tee = readTee(meta);
  const teePart = tee ? await teeShare(full) : null;
  const seminarPaid = full.amount_total - (boltShare ? boltShare.gross : 0) - (teePart ? teePart.gross : 0);
  const addOnline = async (registrationId) => {
    if (tee) {
      await completeTee({
        full, tee, share: teePart, registrationId, firstName, lastName, alert, lang: meta.site_language,
        email: meta.locked_email || details.email, learnLink: learnStartLink(meta.locked_email || details.email),
      });
    }
    if (!bolt) return;
    const pi = full.payment_intent;
    await completeBoltOn({
      full, bolt, share: boltShare, registrationId, firstName, lastName, alert,
      email: details.email, lang: meta.site_language,
      paymentMethod: pi && typeof pi === "object" ? pi.payment_method : null,
    });
  };

  // Cheaper than relying on the constraint, and it keeps the log
  // honest: a redelivered event stops here rather than looking like a
  // failure further down.
  {
    const { data: already } = await supabase
      .from("registrations")
      .select("id")
      .eq("stripe_session_id", full.id)
      .maybeSingle();
    if (already) {
      // safe to repeat: finishes the online course if the first try stopped short
      await addOnline(already.id);
      console.log("Session already handled, nothing to do", { session: full.id });
      return;
    }
  }

  const { data: registration, error } = await supabase
    .from("registrations")
    .insert({
      course_id: meta.course_id,
      first_name: firstName,
      last_name: lastName,
      email: meta.locked_email || details.email,
      // booked on the Spanish site: later emails go in Spanish too
      site_language: LANGUAGES.includes(meta.site_language) ? meta.site_language : null,
      phone: details.phone || null,
      country: details.address?.country || null,
      waiver_signed_at: signedAt,
      waiver_version: accepted ? meta.waiver_version : null,
      payment_status: paymentStatus,
      amount_paid_cents: seminarPaid,
      currency: (full.currency || "eur").toUpperCase(),
      stripe_customer_id: full.customer,
      stripe_session_id: full.id,
      discount_code: discountCode,
      discount_cents: discountCents,
      learnworlds_language: onlineLanguage,
      // The Level 1 check (TGC Level 2, Nathan 20 Nov 2026), or the old
      // yes/no question at Stripe on other courses with a prerequisite.
      prereq_answer: meta.prereq_checked === "found" ? "Level 1 found in our records"
        : meta.prereq_checked === "not_found" ? "Level 1 to check — they said: " + (meta.prereq_answer || "(nothing)")
        : choice("prereq") ? "Said they had completed " + (meta.prerequisite || "the prerequisite") + ": " + (choice("prereq") === "yes" ? "yes" : "not yet") : null,
    })
    .select("id")
    .single();

  if (error) {
    // 23505 = this session is already registered. Stripe redelivers an
    // event whenever a handler returns 500, and the unique index on
    // stripe_session_id then refuses the second insert. That is the
    // retry working exactly as intended, not a person who paid and got
    // nothing — so it must not raise an alarm telling somebody to
    // refund a participant who is correctly on the course.
    if (error.code === "23505") {
      console.log("Already registered, ignoring retry", { session: full.id });
      return;
    }

    // 23514 = the capacity trigger fired: paid but no seat.
    // Nothing to retry — this needs a human and a refund.
    console.error("REGISTRATION FAILED AFTER PAYMENT", {
      session: full.id,
      email: details.email,
      course: meta.course_slug,
      error,
    });
    await alert(
      "Payment taken but registration failed",
      `${firstName} ${lastName} (${details.email}) paid for ${meta.course_slug} ` +
      `but no registration row was created. Stripe session ${full.id}. ` +
      `This probably needs a refund.`
    );
    return;
  }

  // Level 1 not in our records: tell the office so it is checked
  if (meta.prereq_checked === "not_found") {
    await alert(
      "Level 1 to check: " + firstName + " " + lastName,
      `${firstName} ${lastName} (${meta.locked_email || details.email}) booked ${meta.course_slug}, ` +
      `which needs Level 1 first. We could not find their Level 1 under this email.\n\n` +
      `They said: ${meta.prereq_answer || "(nothing)"}\n\n` +
      `It shows as "Level 1 to check" on the course page in the portal.`
    );
  }

  const intent =
    typeof full.payment_intent === "string" ? null : full.payment_intent;
  const intentId = typeof full.payment_intent === "string"
    ? full.payment_intent
    : intent?.id || null;

  // money already taken, recorded as instalment 1
  await addPayment({
    registration_id: registration.id,
    sequence: 1,
    amount_cents: seminarPaid,
    due_date: today(),
    charged_at: new Date().toISOString(),
    status: "paid",
    paid_cents: seminarPaid,
    ...(bolt ? { kind: BOTH } : tee ? { kind: WITH_TEE } : {}),
    stripe_payment_intent_id: intentId,
  });

  // Burn a redemption so single-use codes stop working. The course has
  // to go with it: every seminar now carries its own EB10, and the old
  // one-argument version counted a single sale against every row
  // sharing the code — one Munich registration would have exhausted
  // the count on all of them.
  if (meta.gift_card_id) {
    // A gift card paid part of this. Take what it paid off its balance.
    await redeemCard({
      cardId: meta.gift_card_id,
      cents: Number(meta.gift_cents || 0),
      session: full.id,
      usedFor: "seminar " + (meta.course_slug || meta.course_id),
      registrationId: registration.id,
      vatCountry: meta.gift_vat_country,
      vatPercent: meta.gift_vat_percent,
    });
  }
  if (meta.gift2_card_id) {
    // a second gift card on the same booking (e.g. a Christmas bonus card)
    await redeemCard({
      cardId: meta.gift2_card_id,
      cents: Number(meta.gift2_cents || 0),
      session: full.id,
      usedFor: "seminar " + (meta.course_slug || meta.course_id),
      registrationId: registration.id,
      vatCountry: meta.gift_vat_country,
      vatPercent: meta.gift_vat_percent,
    });
  }
  // A discount code (on its own, or with a gift card) is counted as
  // used. A gift card on its own carries its own code in discount_code
  // and has no discount_codes row to count.
  // (a BirdBox Learn pass is not a discount_codes row either)
  if (discountCode && discountCode !== (meta.gift_code || "") && !meta.locked_email) {
    const { error: bumpError } = await supabase.rpc(
      "bump_discount_redemption",
      { p_code: discountCode, p_course_id: meta.course_id }
    );
    if (bumpError) {
      console.error("Could not count discount redemption", discountCode, bumpError);
    }
  }

  // They may have been declined earlier and come back on their own.
  // Close off anything outstanding for them on this course, so the
  // hourly chase does not write to somebody who has already paid.
  //
  // Matched on email and course rather than session id, because a
  // retry usually starts a new checkout altogether.
  if (details.email) {
    const { error: recoverError } = await supabase
      .from("abandoned_checkouts")
      .update({ recovered_at: new Date().toISOString() })
      .eq("course_id", meta.course_id)
      .ilike("email", String(details.email).replace(/[%_\\]/g, "\\$&"))
      .is("recovered_at", null);

    if (recoverError) {
      console.error("Could not close the abandoned record", recoverError.message);
    }
  }

  if (!accepted) {
    console.warn("Registration created without waiver acceptance", full.id);
  }

  // ---- the free online course, where the course grants one ------
  // Runs before the confirmation email so the LearnWorlds password
  // and enrolment emails arrive first. Like everything else after
  // the money is taken, a failure is recorded and flagged rather
  // than thrown.
  const online = await maybeEnrol({
    registrationId: registration.id,
    meta,
    email: details.email,
    firstName,
    lastName,
    language: onlineLanguage,
  });

  await addOnline(registration.id);

  // ---- the confirmation email ----------------------------------
  // Never allowed to break the webhook: the seat is already booked
  // and the money is taken, so a failed send is logged and flagged,
  // not thrown.
  await sendConfirmation({
    courseId: meta.course_id,
    email: details.email,
    firstName,
    option,
    balanceCents,
    online,
    planMonths: Number(meta.plan_months || 0),
    lang: meta.site_language,
  });

  // ---- monthly payments -----------------------------------------
  if (option === "plan") {
    await schedulePlan({ full, meta, registrationId: registration.id, intent, intentId, firstName, lastName, email: details.email, bolt });
    return;
  }

  // ---- the balance, if this was a deposit ----------------------
  if (option !== "deposit" || balanceCents <= 0) return;

  const dueIso = meta.balance_due_at;
  const finaliseAt = Math.floor(new Date(dueIso).getTime() / 1000);

  const paymentMethod =
    intent?.payment_method ||
    (intentId
      ? (await stripe.paymentIntents.retrieve(intentId)).payment_method
      : null);

  try {
    const invoice = await stripe.invoices.create({
      customer: full.customer,
      collection_method: "charge_automatically",
      default_payment_method: paymentMethod || undefined,
      // Stripe finalises and charges on this date — no cron of ours.
      // auto_advance must be on, or Stripe rejects the date outright.
      auto_advance: true,
      automatically_finalizes_at: finaliseAt,
      currency: full.currency,
      // Same VAT as the deposit — the checkout promised "plus VAT".
      default_tax_rates: meta.vat_rate_id ? [meta.vat_rate_id] : [],
      description: `Balance for ${meta.course_slug}`,
      metadata: {
        registration_id: registration.id,
        course_id: meta.course_id,
        course_slug: meta.course_slug,
        sequence: "2",
      },
    });

    await stripe.invoiceItems.create({
      customer: full.customer,
      invoice: invoice.id,
      amount: balanceCents,
      currency: full.currency,
      description: `Remaining balance — ${meta.course_slug}`,
    });

    await addPayment({
      registration_id: registration.id,
      sequence: 2,
      amount_cents: balanceCents,
      due_date: (dueIso || "").slice(0, 10) || null,
      status: "pending",
      stripe_invoice_id: invoice.id,
    });
  } catch (err) {
    // The deposit is already taken, so never fail the whole webhook —
    // but somebody has to know the balance was not scheduled.
    console.error("Could not schedule balance invoice", registration.id, err);
    await addPayment({
      registration_id: registration.id,
      sequence: 2,
      amount_cents: balanceCents,
      due_date: (dueIso || "").slice(0, 10) || null,
      status: "pending",
      last_error: "Invoice not created: " + (err.message || "unknown"),
    });
    await alert(
      "Balance invoice not scheduled",
      `${firstName} ${lastName} (${details.email}) paid a deposit for ` +
      `${meta.course_slug}, but the balance invoice could not be created. ` +
      `It will need setting up by hand. Error: ${err.message}`
    );
  }
}

// ---------------------------------------------------------------
// the free online course
// ---------------------------------------------------------------
// Returns null when this course grants nothing, so the confirmation
// email can leave the section out entirely.
async function maybeEnrol({ registrationId, meta, email, firstName, lastName, language }) {
  if (meta.grants_online_course !== "yes") return null;

  const { data: course } = await supabase
    .from("courses")
    .select("brand, level, title")
    .eq("id", meta.course_id)
    .single();

  if (!course) return null;

  // They should never reach payment without choosing, since the
  // dropdown is mandatory — but if the field were ever removed, this
  // records the gap rather than silently enrolling them in English.
  if (!language) {
    await supabase.from("registrations").update({
      learnworlds_status: "failed",
      learnworlds_error: "No language was chosen at checkout",
    }).eq("id", registrationId);

    await alert(
      "Online course not granted — no language chosen",
      `${firstName} ${lastName} (${email}) registered for ${meta.course_slug} ` +
      `but no language came through, so they have not been enrolled. ` +
      `Grant it by hand from the portal.`
    );
    return { status: "failed" };
  }

  const result = await grantOnlineCourse(supabase, {
    email,
    firstName,
    lastName,
    brand: course.brand,
    level: course.level,
    language,
    justification: `Included free with ${course.title}`,
  });

  await supabase.from("registrations").update({
    learnworlds_status: result.status,
    learnworlds_user_id: result.userId || null,
    learnworlds_enrolled_at: result.status === "enrolled" ? new Date().toISOString() : null,
    learnworlds_error: result.error || null,
  }).eq("id", registrationId);

  if (result.status !== "enrolled") {
    console.error("LearnWorlds enrolment failed", registrationId, result.error);
    await alert(
      "Online course access not granted",
      `${firstName} ${lastName} (${email}) paid for ${meta.course_slug} and ` +
      `is owed free access to the online course, but the enrolment failed.\n\n` +
      `Reason: ${result.error}\n\n` +
      `They are registered for the seminar and their payment is fine. ` +
      `Grant the online course by hand from the portal.`
    );
  }

  return result;
}

// ---------------------------------------------------------------
// the balance was collected
// ---------------------------------------------------------------
async function onInvoicePaid(invoice) {
  // The €150 BirdBox Mentorship discovery call (mentorship-flow.mjs). Usually
  // already confirmed when it was charged; this covers a card the bank asked
  // the person to confirm on Stripe's page. Safe to run twice.
  if (isMentorshipCall(invoice)) {
    await confirmBooked(invoice);
    return;
  }

  // The online course sold by invoice from the portal: enrol them in
  // LearnWorlds and email them. Lives in online-invoice.mjs.
  if (isOnlineInvoice(invoice)) {
    await onOnlineInvoicePaid(invoice);
    return;
  }

  // An invoice sent from the portal for a block of places. Checked
  // first, because it also carries a course_id and would otherwise be
  // filed as a host payment below.
  if (invoice.metadata?.portal_invoice_id) {
    if (invoice.metadata.kind === "plan_instalment") await onPlanInstalmentPaid(invoice);
    else await onGroupInvoicePaid(invoice);
    return;
  }

  // Invoices that only document money already recorded: the one the
  // seminar checkout makes for its own payment (it carries
  // payment_option), and an invoice issued afterwards for a card
  // payment (payment-invoice.mjs). Filing them below as a host's
  // payment would count the same money twice.
  if (invoice.metadata?.payment_option || invoice.metadata?.kind === "retro_invoice") return;

  const registrationId = invoice.metadata?.registration_id;

  // An invoice carrying a course rather than a registration is money
  // that arrived outside the checkout — a gym prepaying for a block of
  // places, most often. It belongs to the course, not to any one
  // person on it, so it is recorded separately and never touched by
  // the refund or cancellation paths that walk `payments`.
  if (!registrationId) {
    const courseId = invoice.metadata?.course_id;
    if (!courseId) return;

    const line = (invoice.lines?.data && invoice.lines.data[0]) || {};

    // Stripe reports the total including tax; the portal stores prices
    // net, so the two are kept apart rather than added together.
    const tax = invoice.tax ?? invoice.total_tax_amounts?.[0]?.amount ?? null;
    const gross = invoice.amount_paid ?? invoice.total ?? 0;
    const net = tax == null ? gross : gross - tax;

    const spaces = parseInt(invoice.metadata?.spaces, 10);

    const { error } = await supabase
      .from("course_payments")
      .upsert({
        course_id: courseId,
        kind: invoice.metadata?.kind || "host_invoice",
        description: invoice.metadata?.description || line.description || null,
        payer_name: invoice.customer_name || null,
        payer_email: invoice.customer_email || null,
        amount_cents: net,
        vat_cents: tax,
        currency: (invoice.currency || "eur").toUpperCase(),
        spaces: Number.isFinite(spaces) ? spaces : null,
        stripe_invoice_id: invoice.id,
        status: "paid",
        paid_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, { onConflict: "stripe_invoice_id" });

    // Stripe retries on a 500, and an upsert on the invoice id means a
    // retry cannot record the same money twice.
    if (error) throw new Error("course_payments: " + error.message);
    return;
  }

  await recordInstalmentPaid(invoice);
}

// A deposit balance or monthly payment from a website booking has been
// taken. Marks its row in payments as paid and adds the money to what
// the registration has paid, so the course total on the portal is the
// money actually received.
//
// Also called by the portal's "Check plan payments against Stripe",
// which puts right the ones taken before this was fixed. Until then
// the status written here was not one the database accepted, so the
// whole update failed quietly: nothing was marked paid and the course
// total only ever counted the first payment.
//
// paid_cents is set once, in the same update that claims the row, so
// a webhook retry and the portal check can never count it twice.
export async function recordInstalmentPaid(invoice) {
  const { data: row } = await supabase
    .from("payments")
    .select("id, registration_id, paid_cents")
    .eq("stripe_invoice_id", invoice.id)
    .maybeSingle();
  if (!row) return { recorded: false, reason: "no payment row" };
  if (row.paid_cents != null) return { recorded: false, reason: "already recorded" };

  // the seminar's share, when the online course is on the same plan
  const amount = seminarShare(invoice);
  const paidAt = invoice.status_transitions?.paid_at
    ? new Date(invoice.status_transitions.paid_at * 1000).toISOString()
    : new Date().toISOString();
  const intentId = await invoiceIntent(invoice);

  const { data: claimed, error } = await supabase
    .from("payments")
    .update({
      status: "paid",
      charged_at: paidAt,
      paid_cents: amount,
      // The refund paths only refund rows that carry this.
      ...(intentId ? { stripe_payment_intent_id: intentId } : {}),
      last_error: null,
    })
    .eq("id", row.id)
    .is("paid_cents", null)
    .select("id");
  if (error) throw new Error("payments: " + error.message);
  if (!claimed || !claimed.length) return { recorded: false, reason: "already recorded" };

  // Saved without its Stripe reference, a refund would skip this payment
  // (the 20 Oct problem). A course cancel tries to look it up again, but
  // the office should know now (step 4C, 30 Nov 2026).
  if (!intentId) {
    await alert("Plan payment saved without its Stripe reference",
      `A monthly plan payment of ${(amount / 100).toFixed(2)} ${String(invoice.currency || "").toUpperCase()} (Stripe invoice ${invoice.number || invoice.id}) ` +
      `was recorded, but Stripe did not say which payment it was. If this person is refunded, check this payment is included. Tell Claude and it will look into it.`);
  }

  const registrationId = row.registration_id;
  const { data: reg } = await supabase
    .from("registrations").select("amount_paid_cents").eq("id", registrationId).single();
  const patch = { amount_paid_cents: ((reg && reg.amount_paid_cents) || 0) + amount };

  // Paid in full only once nothing is left to collect — a monthly plan
  // has several payments, a deposit booking just the one balance. The
  // first payment is always taken at checkout; older ones are still
  // labelled pending, so they are left out of the question.
  const { data: open } = await supabase
    .from("payments")
    .select("id")
    .eq("registration_id", registrationId)
    .gt("sequence", 1)
    .in("status", ["pending", "failed"]);
  if (!open || !open.length) patch.payment_status = "paid_in_full";

  const { error: regErr } = await supabase.from("registrations").update(patch).eq("id", registrationId);
  if (regErr) throw new Error("registrations: " + regErr.message);

  await clearOverdue({ registrationId });
  return { recorded: true, amount };
}

// Newer Stripe API versions moved the payment intent off the invoice and
// into "invoice payments". The stripe package here is older than that
// (it has no stripe.invoicePayments), so the earlier version of this
// threw, the error was swallowed, and from about 20 Oct 2026 every plan
// payment was saved without its Stripe reference. Refunds then could
// not find the money ("refund it by hand"). Ask the API directly.
export async function invoiceIntent(invoice) {
  const direct = invoice.payment_intent;
  if (direct) return typeof direct === "string" ? direct : direct.id;
  try {
    const r = await fetch(
      "https://api.stripe.com/v1/invoice_payments?limit=5&invoice=" + encodeURIComponent(invoice.id),
      { headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}` } });
    if (!r.ok) {
      console.error("invoice_payments lookup failed", invoice.id, r.status);
      return null;
    }
    const list = await r.json();
    for (const p of list.data || []) {
      if (p.status && p.status !== "paid") continue;
      const pi = p.payment && p.payment.payment_intent;
      if (pi) return typeof pi === "string" ? pi : pi.id;
    }
  } catch (err) {
    console.error("invoice_payments lookup failed", invoice.id, err.message);
  }
  return null;
}

// ---------------------------------------------------------------
// payment plans sent from the portal
// ---------------------------------------------------------------
// The payer agrees on /plan/, pays the deposit through Stripe
// Checkout, and their card is saved. From here Stripe charges each
// instalment on its date by itself — every one is created now as a
// draft that Stripe finalises and charges automatically, the same way
// website deposit bookings charge their balance.

// A missed payment puts a flag on the person: the portal shows it in
// red and asks before they are marked as attended. Cleared as soon as
// the missing payment is taken.
async function flagOverdue(filter, note) {
  let q = supabase.from("registrations").update({
    payment_overdue_at: new Date().toISOString(),
    payment_overdue_note: note,
  });
  q = filter.invoiceId ? q.eq("invoice_id", filter.invoiceId) : q.eq("id", filter.registrationId);
  const { error } = await q.is("payment_overdue_at", null);
  if (error) console.error("Could not flag overdue payment", error.message);
}

async function clearOverdue(filter) {
  let q = supabase.from("registrations").update({ payment_overdue_at: null, payment_overdue_note: null });
  q = filter.invoiceId ? q.eq("invoice_id", filter.invoiceId) : q.eq("id", filter.registrationId);
  const { error } = await q;
  if (error) console.error("Could not clear overdue flag", error.message);
}

// ---------------------------------------------------------------
// monthly payments booked on the website
// ---------------------------------------------------------------
// The first payment is taken at checkout. Every later one is created
// now as a Stripe invoice that Stripe finalises and charges itself on
// its date, from the card saved at checkout — the same way a deposit
// booking's balance is taken. Each one is a row in payments; the
// registration becomes paid_in_full when none are left unpaid.
async function schedulePlan({ full, meta, registrationId, intent, intentId, firstName, lastName, email, bolt }) {
  const parts = String(meta.plan_parts || "").split("|").filter(Boolean).map((p) => {
    const [n, cents, due] = p.split(":");
    return { n: Number(n), cents: Number(cents), due };
  }).filter((x) => x.n && x.cents > 0 && /^\d{4}-\d{2}-\d{2}$/.test(x.due));
  if (!parts.length) return;

  const paymentMethod =
    intent?.payment_method ||
    (intentId ? (await stripe.paymentIntents.retrieve(intentId)).payment_method : null);

  // Stripe charges later invoices to the customer's default card.
  if (full.customer && paymentMethod) {
    try {
      await stripe.customers.update(full.customer, { invoice_settings: { default_payment_method: paymentMethod } });
    } catch (err) { console.error("Could not set default card", err.message); }
  }

  const problems = [];
  for (const part of parts) {
    const sequence = part.n + 1;
    // the online course on the same plan: one invoice, two lines, two VAT rates
    const online = bolt && bolt.mode === "together" ? bolt.parts.find((p) => p.n === part.n) : null;
    try {
      const invoice = await stripe.invoices.create({
        customer: full.customer,
        collection_method: "charge_automatically",
        default_payment_method: paymentMethod || undefined,
        auto_advance: true,
        automatically_finalizes_at: dueStamp(part.due),
        currency: full.currency,
        default_tax_rates: meta.vat_rate_id && !online ? [meta.vat_rate_id] : [],
        description: `Payment ${part.n + 1} of ${parts.length + 1} — ${meta.course_slug}`,
        metadata: {
          registration_id: registrationId,
          course_id: meta.course_id,
          course_slug: meta.course_slug,
          sequence: String(sequence),
          kind: "reg_instalment",
          ...(online ? bothMetadata(bolt, online) : {}),
        },
      });
      await stripe.invoiceItems.create({
        customer: full.customer,
        invoice: invoice.id,
        amount: part.cents,
        currency: full.currency,
        description: `Monthly payment ${part.n} of ${parts.length} — ${meta.course_slug}`,
        ...(online ? { tax_rates: meta.vat_rate_id ? [meta.vat_rate_id] : [], metadata: { part: "seminar" } } : {}),
      });
      if (online) await addOnlineLine({ invoice, customer: full.customer, currency: full.currency, bolt, part: online, of: parts.length + 1 });
      await addPayment({
        registration_id: registrationId,
        sequence,
        amount_cents: part.cents,
        due_date: part.due,
        status: "pending",
        stripe_invoice_id: invoice.id,
        ...(online ? { kind: BOTH } : {}),
      });
    } catch (err) {
      console.error("Could not schedule monthly payment", registrationId, part.n, err);
      problems.push(`Payment ${part.n} (${part.due}): ${err.message}`);
      await addPayment({
        registration_id: registrationId,
        sequence,
        amount_cents: part.cents,
        due_date: part.due,
        status: "pending",
        last_error: "Invoice not created: " + (err.message || "unknown"),
      });
    }
  }

  if (problems.length) {
    await alert(
      "Monthly payments NOT all scheduled",
      `${firstName} ${lastName} (${email}) booked ${meta.course_slug} on monthly payments. ` +
      `The first payment was taken, but these could not be set up in Stripe and need doing by hand:\n` +
      problems.join("\n")
    );
  }
}

function dueStamp(isoDate) {
  // 09:00 UTC on the due day, so it lands in working hours in Europe.
  return Math.floor(new Date(isoDate + "T09:00:00Z").getTime() / 1000);
}

const paidText = (inv) => `${((inv.amount_paid ?? inv.amount_total ?? inv.total ?? 0) / 100).toFixed(2)} ${String(inv.currency || "").toUpperCase()}`;

async function onPlanDepositPaid(session) {
  const id = session.metadata.portal_invoice_id;
  const { data: row, error } = await supabase
    .from("invoices")
    .select("*, courses ( title, brand )")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error("invoices: " + error.message);
  const payer = session.customer_details?.email || session.customer_email || "Someone";
  if (!row) {
    console.warn("Plan deposit for unknown invoice", id);
    await alert("Plan deposit paid for a removed plan",
      `${payer} paid a plan deposit of ${paidText(session)} (Stripe checkout ${session.id}), ` +
      `but that plan is no longer in the portal, so nobody has been booked and no monthly payments are set up.\n\n` +
      `Book them by hand or refund the deposit in Stripe.`);
    return;
  }
  // Cancelled in the portal, but the deposit link was still open and the
  // person paid (step 4C, 30 Nov 2026).
  if (row.plan_state === "cancelled") {
    await alert("Plan deposit paid after the plan was cancelled",
      `${payer} paid a plan deposit of ${paidText(session)} for ${row.courses?.title || "a course"}, ` +
      `but the plan had already been cancelled in the portal, so nothing has been set up.\n\n` +
      `Refund the deposit in Stripe, or set the plan up again by hand.`);
    return;
  }

  // Stripe can send the same event twice, or again if this run is slow.
  // Claiming the plan first means only one run ever schedules the
  // instalments.
  if (row.plan_state !== "awaiting_deposit") return;
  const { data: claimed } = await supabase
    .from("invoices")
    .update({ plan_state: "active", status: "paid" })
    .eq("id", row.id)
    .eq("plan_state", "awaiting_deposit")
    .select("id");
  if (!claimed || !claimed.length) return;

  const full = await stripe.checkout.sessions.retrieve(session.id, { expand: ["payment_intent"] });
  const intent = full.payment_intent;
  const paymentMethod = intent && typeof intent === "object" ? intent.payment_method : null;
  const customer = full.customer || row.stripe_customer_id;

  // Future instalments are charged to this card without the customer
  // present, which is what they agreed to on the plan page.
  if (customer && paymentMethod) {
    try {
      await stripe.customers.update(customer, { invoice_settings: { default_payment_method: paymentMethod } });
    } catch (err) {
      console.error("Could not set default card", err.message);
    }
  }

  let taxRateId = null;
  if (row.vat_country && Number(row.vat_rate) > 0) {
    const { data: vr } = await supabase
      .from("vat_rates").select("stripe_tax_rate_id").eq("code", row.vat_country).maybeSingle();
    taxRateId = vr && vr.stripe_tax_rate_id ? vr.stripe_tax_rate_id : null;
  }

  const course = (row.courses && row.courses.title) || "course";
  const schedule = Array.isArray(row.schedule) ? row.schedule.map((x) => ({ ...x })) : [];
  const problems = [];

  for (const item of schedule) {
    if (item.kind === "deposit") {
      item.status = "paid";
      item.paid_at = new Date().toISOString();
      item.paid_cents = full.amount_total;
      continue;
    }
    try {
      const inv = await stripe.invoices.create({
        customer,
        collection_method: "charge_automatically",
        default_payment_method: paymentMethod || undefined,
        auto_advance: true,
        automatically_finalizes_at: dueStamp(item.due_date),
        currency: String(row.currency).toLowerCase(),
        default_tax_rates: taxRateId ? [taxRateId] : [],
        description: `Instalment ${item.n} of ${row.instalments} — ${course}`,
        metadata: {
          portal_invoice_id: row.id,
          course_id: row.course_id,
          kind: "plan_instalment",
          n: String(item.n),
        },
      });
      await stripe.invoiceItems.create({
        customer,
        invoice: inv.id,
        amount: item.net_cents,
        currency: String(row.currency).toLowerCase(),
        description: `${course} — instalment ${item.n} of ${row.instalments} (${row.places} place${row.places === 1 ? "" : "s"})`,
      });
      item.stripe_invoice_id = inv.id;
      item.status = "scheduled";
    } catch (err) {
      console.error("Could not schedule instalment", item.n, err);
      item.status = "not_scheduled";
      item.error = err.message;
      problems.push(`Instalment ${item.n} (${item.due_date}): ${err.message}`);
    }
  }

  const { data: saved, error: upErr } = await supabase
    .from("invoices")
    .update({
      status: "paid",
      plan_state: "active",
      paid_at: new Date().toISOString(),
      paid_cents: full.amount_total || 0,
      payment_method_id: paymentMethod,
      stripe_customer_id: customer,
      schedule,
    })
    .eq("id", row.id)
    .select("payer_name, business_name, payer_email, places, names_token, names_emailed_at, courses ( title, brand )")
    .single();
  if (upErr) throw new Error("invoices: " + upErr.message);

  // One place: the payer is the participant, so they are registered
  // now. The names page they land on then shows them as registered.
  let registered = false;
  if (row.places === 1 && !saved.names_emailed_at) {
    registered = await registerPayer({ ...row, plan_state: "active", paid_cents: full.amount_total || 0 });
    if (registered) await supabase.from("invoices").update({ names_emailed_at: new Date().toISOString() }).eq("id", row.id);
  }

  // The Checkout success page takes them straight to the names form;
  // this email is the copy they can come back to.
  let emailed = !!saved.names_emailed_at || registered;
  if (!emailed) {
    emailed = await sendNamesForm(saved, { number: "", id: session.id });
    if (emailed) await supabase.from("invoices").update({ names_emailed_at: new Date().toISOString() }).eq("id", row.id);
  }

  const who = row.business_name || row.payer_name;
  await alert(
    problems.length ? "Payment plan started — SOME INSTALMENTS NOT SCHEDULED" : "Payment plan started",
    `${who} paid the deposit of ${((full.amount_total || 0) / 100).toFixed(2)} ${String(row.currency).toUpperCase()} ` +
    `for ${row.places} place${row.places === 1 ? "" : "s"} on ${course}. ` +
    `${row.instalments} monthly instalment${row.instalments === 1 ? "" : "s"} follow.\n\n` +
    (registered ? `${row.payer_name} has been registered and sent their confirmation.`
      : emailed ? "They have been sent the form to name each person."
      : "The names form email did NOT send — copy the form link from the portal.") +
    (problems.length ? "\n\nThese instalments could not be set up in Stripe and need doing by hand:\n" + problems.join("\n") : "")
  );
}

async function onPlanInstalmentPaid(invoice) {
  const id = invoice.metadata.portal_invoice_id;
  const n = Number(invoice.metadata.n);
  const { data: row, error } = await supabase
    .from("invoices")
    .select("id, places, currency, instalments, paid_cents, schedule, plan_state, payer_name, business_name, courses ( title )")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error("invoices: " + error.message);
  if (!row) return;

  const schedule = Array.isArray(row.schedule) ? row.schedule.map((x) => ({ ...x })) : [];
  const item = schedule.find((x) => x.n === n && x.kind !== "deposit");
  if (!item || item.status === "paid") return; // retry of an event already handled

  const amount = invoice.amount_paid || 0;
  item.status = "paid";
  item.paid_at = new Date().toISOString();
  item.paid_cents = amount;
  delete item.error;

  const done = schedule.filter((x) => x.kind !== "deposit").every((x) => x.status === "paid");
  const stillMissed = schedule.some((x) => x.kind !== "deposit" && ["retrying", "failed"].includes(x.status));
  if (!stillMissed) await clearOverdue({ invoiceId: row.id });

  await supabase.from("invoices").update({
    schedule,
    paid_cents: (row.paid_cents || 0) + amount,
    plan_state: done ? "completed" : (row.plan_state === "failed" ? "active" : row.plan_state),
  }).eq("id", row.id);

  // Everyone named so far gets their share of this payment.
  const { data: regs } = await supabase
    .from("registrations").select("id, amount_paid_cents").eq("invoice_id", row.id);
  const share = Math.round(amount / row.places);
  for (const r of regs || []) {
    const patch = { amount_paid_cents: (r.amount_paid_cents || 0) + share };
    if (done) patch.payment_status = "paid_in_full";
    await supabase.from("registrations").update(patch).eq("id", r.id);
  }

  if (done) {
    await alert(
      "Payment plan completed",
      `${row.business_name || row.payer_name} has paid the final instalment for ` +
      `${(row.courses && row.courses.title) || "a course"}. Everyone on it is now paid in full.`
    );
  }
}

async function onPlanInstalmentFailed(invoice) {
  await flagOverdue(
    { invoiceId: invoice.metadata.portal_invoice_id },
    `Instalment ${invoice.metadata.n} declined ${new Date().toISOString().slice(0, 10)}`
  );

  // Stripe retries a failed card several times. The payer and the
  // office are told once, on the first failure, not on every retry.
  if ((invoice.attempt_count || 0) > 1) return;

  const id = invoice.metadata.portal_invoice_id;
  const n = Number(invoice.metadata.n);
  const { data: row } = await supabase
    .from("invoices")
    .select("id, schedule, payer_name, business_name, payer_email, instalments, currency, courses ( title, brand )")
    .eq("id", id).maybeSingle();
  if (!row) return;

  const schedule = Array.isArray(row.schedule) ? row.schedule.map((x) => ({ ...x })) : [];
  const item = schedule.find((x) => x.n === n && x.kind !== "deposit");
  if (item) { item.status = "retrying"; item.error = "Card declined — Stripe is retrying"; }
  await supabase.from("invoices").update({ schedule }).eq("id", row.id);

  const course = (row.courses && row.courses.title) || "your course";
  const amount = `${((invoice.amount_due || 0) / 100).toFixed(2)} ${String(row.currency).toUpperCase()}`;
  const link = invoice.hosted_invoice_url;
  const first = String(row.payer_name || "").trim().split(/\s+/)[0] || "there";

  const key = process.env.RESEND_API_KEY;
  if (key && row.payer_email) {
    try {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: process.env.CONFIRM_FROM || process.env.ALERT_FROM || REPLY_TO,
          to: [row.payer_email],
          reply_to: REPLY_TO,
          subject: `Payment not taken — ${course}`,
          text: [
            `Hi ${first},`,
            "",
            `We tried to take instalment ${n} of ${row.instalments} (${amount}) for ${course}, but the card was declined.`,
            "",
            "We will try again automatically over the next few days. To pay now, or to use a different card:",
            link || "(reply to this email and we will send you a link)",
            "",
            "Any questions, just reply to this email.",
            "",
            "BirdBox Coaching",
          ].join("\n"),
        }),
      });
    } catch (err) {
      console.error("Could not email payer about failed instalment", err);
    }
  }

  await alert(
    "Payment plan instalment failed",
    `Instalment ${n} of ${row.instalments} (${amount}) for ${row.business_name || row.payer_name} ` +
    `(${row.payer_email}) on ${course} was declined. They have been emailed a link to pay or change card; ` +
    `Stripe will keep retrying.` + (link ? `\n\n${link}` : "")
  );
}

async function onPlanInstalmentGivenUp(invoice) {
  const id = invoice.metadata.portal_invoice_id;
  const n = Number(invoice.metadata.n);
  const { data: row } = await supabase
    .from("invoices")
    .select("id, schedule, payer_name, business_name, payer_email, instalments, currency, courses ( title )")
    .eq("id", id).maybeSingle();
  if (!row) return;

  const schedule = Array.isArray(row.schedule) ? row.schedule.map((x) => ({ ...x })) : [];
  const item = schedule.find((x) => x.n === n && x.kind !== "deposit");
  if (item && item.status === "paid") return;
  if (item) { item.status = "failed"; item.error = "All retries failed"; }
  await supabase.from("invoices").update({ schedule, plan_state: "failed" }).eq("id", row.id);
  await flagOverdue({ invoiceId: row.id }, `Instalment ${n} unpaid — retries exhausted`);

  await alert(
    "Payment plan instalment UNPAID",
    `Stripe has stopped retrying instalment ${n} of ${row.instalments} ` +
    `(${((invoice.amount_due || 0) / 100).toFixed(2)} ${String(row.currency).toUpperCase()}) ` +
    `for ${row.business_name || row.payer_name} (${row.payer_email}) on ` +
    `${(row.courses && row.courses.title) || "a course"}. This needs chasing by hand.` +
    (invoice.hosted_invoice_url ? `\n\nPay link: ${invoice.hosted_invoice_url}` : "")
  );
}

// The email that sends a payer their plan link, from the portal.
export async function sendPlanEmail(row, course) {
  const key = process.env.RESEND_API_KEY;
  if (!key || !row.names_token || !row.payer_email) return false;

  const brandKey = String(course.brand || "").toLowerCase();
  const accent = (BRAND[brandKey] || {}).colour || "#2f7fd0";
  const link = `${SITE_URL.replace(/\/+$/, "")}/plan/?t=${row.names_token}`;
  const first = String(row.payer_name || "").trim().split(/\s+/)[0] || "there";
  const cur = String(row.currency).toUpperCase();
  const m = (c) => `${cur} ${(c / 100).toFixed(2)}`;
  const n = row.places;

  const text = [
    `Hi ${first},`,
    "",
    `Here is your payment plan for ${n} place${n === 1 ? "" : "s"} on ${course.title}: ` +
    `${m(row.total_cents)} in total — a deposit of ${m(row.deposit_cents)} today, then ` +
    `${row.instalments} monthly payment${row.instalments === 1 ? "" : "s"}.`,
    "",
    "Open the link to see the full schedule, agree to the plan and pay the deposit:",
    link,
    "",
    "Your places are confirmed as soon as the deposit is paid.",
    "",
    "Any questions, just reply to this email.",
    "",
    "BirdBox Coaching",
  ].join("\n");

  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;color:#16181b;font-size:16px;line-height:1.55;">
  <p>Hi ${esc(first)},</p>
  <p>Here is your payment plan for ${n} place${n === 1 ? "" : "s"} on <strong>${esc(course.title)}</strong>:
  <strong>${esc(m(row.total_cents))}</strong> in total — a deposit of ${esc(m(row.deposit_cents))} today, then
  ${row.instalments} monthly payment${row.instalments === 1 ? "" : "s"}.</p>
  <p style="margin:28px 0;"><a href="${link}" style="background:${accent};color:#fff;text-decoration:none;font-weight:700;padding:13px 22px;border-radius:6px;display:inline-block;">See the plan and pay the deposit</a></p>
  <p>Your places are confirmed as soon as the deposit is paid.</p>
  <p>Any questions, just reply to this email.</p>
  <p>BirdBox Coaching</p>
  <p style="color:#888;font-size:13px;margin-top:32px;border-top:1px solid #e0e0e0;padding-top:16px;">
    BirdBox Coaching Limited · 19 Baggot Street Lower, Dublin 2, D02 X658, Ireland
  </p>
</div>`;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.CONFIRM_FROM || process.env.ALERT_FROM || REPLY_TO,
        to: [row.payer_email],
        reply_to: REPLY_TO,
        subject: `Your payment plan — ${course.title}`,
        text, html,
      }),
    });
    if (!res.ok) { console.error("Plan email rejected", res.status, await res.text()); return false; }
    return true;
  } catch (err) {
    console.error("Could not send plan email", err);
    return false;
  }
}

// ---------------------------------------------------------------
// a portal invoice for a block of places was paid
// ---------------------------------------------------------------
// Only the invoice is marked paid. People are added against it in the
// portal afterwards, and each gets their confirmation as they are
// added. Safe to run twice: a retry just writes the same values.
async function onGroupInvoicePaid(invoice) {
  const id = invoice.metadata.portal_invoice_id;

  const { data: row, error } = await supabase
    .from("invoices")
    .update({
      status: "paid",
      paid_at: new Date().toISOString(),
      total_cents: invoice.amount_paid ?? invoice.total ?? null,
      last_error: null,
    })
    .eq("id", id)
    .select("id, course_id, kind, plan_state, paid_cents, total_cents, currency, unit_price_cents, vat_rate, discount_code, discount_percent, discount_amount_cents, payer_name, business_name, payer_email, places, names_token, names_emailed_at, split_role, split_host_id, prefill_names, courses ( title, brand )")
    .maybeSingle();

  if (error) throw new Error("invoices: " + error.message);
  if (!row) {
    console.warn("Paid portal invoice has no row", { id, invoice: invoice.id });
    // Paid, but the invoice was removed from the portal, so nobody is
    // booked (step 4C, 30 Nov 2026).
    await alert("Payment for a removed invoice",
      `${invoice.customer_email || "Someone"} paid ${paidText(invoice)} on Stripe invoice ${invoice.number || invoice.id}, ` +
      `but that invoice is no longer in the portal (it was deleted), so nobody has been booked for it.\n\n` +
      `Book them by hand or refund the payment in Stripe.`);
    return;
  }

  // Half of a split place (gym share or participant share): the people
  // are already on the course, so no names form and no registering the
  // payer — just settle who is now fully paid.
  if (row.split_role) {
    await onSplitInvoicePaid(row, invoice);
    return;
  }

  // The people were named when the invoice was sent: register them now,
  // each with their confirmation, rather than asking the payer for names
  // already given. Any places left unnamed still get the form below.
  if (Array.isArray(row.prefill_names) && row.prefill_names.length && !row.names_emailed_at) {
    const added = [], problems = [];
    for (const p of row.prefill_names) {
      const r = await addPlace({ invoiceId: row.id, first: p.first_name, last: p.last_name, email: p.email });
      if (r.error) problems.push(`${p.first_name} ${p.last_name}: ${r.error}`);
      else added.push(`${p.first_name} ${p.last_name}`);
    }
    const course = (row.courses && row.courses.title) || "a course";
    await alert(
      problems.length ? "Invoice paid — NOT everyone registered" : "Invoice paid — registered",
      `${row.business_name || row.payer_name} paid invoice ${invoice.number || invoice.id} for ${course}.\n\n` +
      (added.length ? `Registered and sent their confirmation: ${added.join(", ")}.\n` : "") +
      (problems.length ? `Could not register (add them by hand on the course):\n${problems.join("\n")}\n` : "")
    );
    if (added.length + problems.length >= row.places) {
      await supabase.from("invoices").update({ names_emailed_at: new Date().toISOString() }).eq("id", id);
      return;
    }
  }

  // One place: the payer is the participant. Register them straight
  // away instead of asking them to fill in a form for themselves.
  if (row.places === 1 && !row.names_emailed_at) {
    const done = await registerPayer(row);
    if (done) {
      await supabase.from("invoices").update({ names_emailed_at: new Date().toISOString() }).eq("id", id);
      await alert(
        "Invoice paid — registered",
        `${row.payer_name} paid invoice ${invoice.number || invoice.id} for 1 place on ` +
        `${(row.courses && row.courses.title) || "a course"} and has been registered and sent their confirmation.`
      );
      return;
    }
  }

  const who = row.business_name || row.payer_name;
  const course = (row.courses && row.courses.title) || "a course";
  const paidLine =
    `${who} has paid invoice ${invoice.number || invoice.id} for ${row.places} ` +
    `place${row.places === 1 ? "" : "s"} on ${course}: ` +
    `${((invoice.amount_paid || 0) / 100).toFixed(2)} ${(invoice.currency || "").toUpperCase()}.`;

  // Stripe can deliver the same event twice; the payer gets one email.
  if (row.names_emailed_at) return;

  const sent = await sendNamesForm(row, invoice);
  if (sent) {
    await supabase.from("invoices").update({ names_emailed_at: new Date().toISOString() }).eq("id", id);
    await alert(
      "Invoice paid",
      paidLine + "\n\n" +
      `${row.payer_email} has been emailed the form to name each person. ` +
      `Everyone is registered and sent their confirmation as they are named — ` +
      `nothing to do unless they ask for help.`
    );
  } else {
    await alert(
      "Invoice paid — names form NOT sent",
      paidLine + "\n\n" +
      `The email asking ${row.payer_email} to name the participants did not send. ` +
      `Open the course in the portal → Admin → Participant invoices, and either ` +
      `copy the form link to them yourself or add each person.`
    );
  }
}

// A place paid partly by a gym and partly by the participant. Works out,
// for everyone on the split, what has been paid so far; whoever now has
// BOTH halves in is paid in full and sent their confirmation. Safe to
// run twice: the move to paid_in_full is claimed in one update, so a
// confirmation only ever goes once.
async function onSplitInvoicePaid(row, invoice) {
  const hostId = row.split_role === "host" ? row.id : row.split_host_id;
  // A paid share whose gym invoice cannot be found: nobody moves to paid
  // in full and nobody is told (step 4C, 30 Nov 2026).
  const lost = (why) => alert("Split invoice paid but not settled",
    `Invoice ${invoice.number || invoice.id} (${row.split_role} share, ${row.payer_name || row.business_name || row.payer_email || "unknown payer"}) was paid, ` +
    `but ${why}, so nobody was marked paid in full or sent a confirmation. Check the split in the portal.`);
  if (!hostId) { await lost("it has no gym invoice linked"); return; }

  const [{ data: host }, { data: parts }] = await Promise.all([
    supabase.from("invoices").select("id, status, total_cents, places, payer_name, business_name").eq("id", hostId).single(),
    supabase.from("invoices").select("id, status, total_cents").eq("split_host_id", hostId),
  ]);
  if (!host) { await lost("its gym invoice could not be found"); return; }
  const partById = Object.fromEntries((parts || []).map((p) => [p.id, p]));
  const hostPaid = host.status === "paid";
  const hostShare = hostPaid ? Math.round((host.total_cents || 0) / Math.max(1, host.places || 1)) : 0;

  const { data: regs } = await supabase
    .from("registrations")
    .select("id, course_id, first_name, last_name, email, payment_status, status, invoice_id")
    .in("invoice_id", Object.keys(partById).length ? Object.keys(partById) : ["00000000-0000-0000-0000-000000000000"]);

  const nowFull = [];
  for (const reg of regs || []) {
    if ((reg.status || "active") !== "active" || reg.payment_status === "refunded") continue;
    const own = partById[reg.invoice_id];
    const ownPaid = own && own.status === "paid";
    const paid = (ownPaid ? own.total_cents || 0 : 0) + hostShare;
    const both = ownPaid && hostPaid;

    if (both) {
      const { data: claimed } = await supabase.from("registrations")
        .update({ amount_paid_cents: paid, payment_status: "paid_in_full" })
        .eq("id", reg.id).neq("payment_status", "paid_in_full")
        .select("id");
      if (claimed && claimed.length) {
        await sendConfirmation({
          courseId: reg.course_id, email: reg.email, firstName: reg.first_name,
          option: "full", balanceCents: 0, online: null,
        });
        nowFull.push(`${reg.first_name} ${reg.last_name}`);
      }
    } else {
      await supabase.from("registrations")
        .update({ amount_paid_cents: paid, payment_status: paid > 0 ? "deposit_paid" : "pending" })
        .eq("id", reg.id).neq("payment_status", "paid_in_full");
    }
  }

  const who = row.split_role === "host" ? (host.business_name || host.payer_name) : row.payer_name;
  const course = (row.courses && row.courses.title) || "a course";
  const waiting = (regs || []).length - nowFull.length;
  await alert(
    "Split invoice paid",
    `${who} has paid invoice ${invoice.number || invoice.id} ` +
    `(${row.split_role === "host" ? "the host's share" : "their own share"}) for ${course}.\n\n` +
    (nowFull.length ? `Now paid in full and sent their confirmation: ${nowFull.join(", ")}.\n` : "") +
    (hostPaid ? "" : "Still waiting on the host's invoice.\n") +
    (waiting > 0 && hostPaid ? "Some participants have still to pay their share.\n" : "")
  );
}

// Registers the payer themselves on a one-place invoice or plan, the
// same way the names form would. Returns false (and the names form is
// used instead) if their name cannot be split into first and last, the
// course is full, or anything else stops it.
async function registerPayer(row) {
  const parts = String(row.payer_name || "").trim().split(/\s+/);
  const first = parts.shift() || "";
  const last = parts.join(" ");
  if (!first || !last || !row.payer_email) return false;

  // A course with a free online course needs the language chosen, which
  // only the names form asks — so one place on such a course still
  // goes through the form.
  const { data: c } = await supabase
    .from("courses").select("grants_online_course").eq("id", row.course_id).maybeSingle();
  if (c && c.grants_online_course) return false;

  const { count } = await supabase
    .from("registrations").select("id", { count: "exact", head: true }).eq("invoice_id", row.id);
  if ((count || 0) > 0) return true;

  const isPlan = row.kind === "plan";
  const vatFactor = 1 + (Number(row.vat_rate) || 0) / 100;
  const discountEach = row.discount_amount_cents
    ? Math.round(row.discount_amount_cents * vatFactor)
    : Math.round((row.unit_price_cents || 0) * (Number(row.discount_percent) || 0) / 100 * vatFactor);

  const { error } = await supabase.from("registrations").insert({
    course_id: row.course_id,
    first_name: first,
    last_name: last,
    email: row.payer_email,
    status: "active",
    source: "manual",
    source_note: isPlan ? "Payment plan — " + row.payer_name : "Invoice — " + row.payer_name,
    payment_status: isPlan && row.plan_state !== "completed" ? "deposit_paid" : "paid_in_full",
    amount_paid_cents: (isPlan ? row.paid_cents : row.total_cents) || 0,
    currency: String(row.currency || "EUR").toUpperCase(),
    discount_code: row.discount_code || null,
    discount_cents: discountEach,
    invoice_id: row.id,
  });
  if (error) {
    console.error("Could not register payer", error);
    return false;
  }

  await sendConfirmation({
    courseId: row.course_id,
    email: row.payer_email,
    firstName: first,
    option: "full",
    balanceCents: 0,
    online: null,
  });
  return true;
}

// The email to whoever paid, with the link to the names form.
export async function sendNamesForm(row, invoice) {
  const key = process.env.RESEND_API_KEY;
  if (!key || !row.names_token || !row.payer_email) return false;

  const brandKey = String((row.courses && row.courses.brand) || "").toLowerCase();
  const accent = (BRAND[brandKey] || {}).colour || "#2f7fd0";
  const course = (row.courses && row.courses.title) || "the course";
  const link = `${SITE_URL.replace(/\/+$/, "")}/invoice-names/?t=${row.names_token}`;
  const first = String(row.payer_name || "").trim().split(/\s+/)[0] || "there";
  const n = row.places;

  const text = [
    `Hi ${first},`,
    "",
    `Thank you — your payment for ${n} place${n === 1 ? "" : "s"} on ${course} has been received.`,
    "",
    `Please tell us who is coming. For each person we need their name as it should appear on their certificate, their email and a phone number:`,
    link,
    "",
    `Each person is registered and emailed their confirmation as soon as you submit. If you do not have every name yet, fill in the ones you have and use the same link again later.`,
    "",
    "Any questions, just reply to this email.",
    "",
    "BirdBox Coaching",
  ].join("\n");

  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;color:#16181b;font-size:16px;line-height:1.55;">
  <p>Hi ${esc(first)},</p>
  <p>Thank you — your payment for ${n} place${n === 1 ? "" : "s"} on <strong>${esc(course)}</strong> has been received.</p>
  <p>Please tell us who is coming. For each person we need their name as it should appear on their certificate, their email and a phone number.</p>
  <p style="margin:28px 0;"><a href="${link}" style="background:${accent};color:#fff;text-decoration:none;font-weight:700;padding:13px 22px;border-radius:6px;display:inline-block;">Name your participants</a></p>
  <p>Each person is registered and emailed their confirmation as soon as you submit. If you do not have every name yet, fill in the ones you have and use the same link again later.</p>
  <p>Any questions, just reply to this email.</p>
  <p>BirdBox Coaching</p>
  <p style="color:#888;font-size:13px;margin-top:32px;border-top:1px solid #e0e0e0;padding-top:16px;">
    Invoice ${esc(invoice.number || "")} · BirdBox Coaching Limited · 19 Baggot Street Lower, Dublin 2, D02 X658, Ireland
  </p>
</div>`;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.CONFIRM_FROM || process.env.ALERT_FROM || REPLY_TO,
        to: [row.payer_email],
        reply_to: REPLY_TO,
        subject: `Who is coming? Name your participants — ${course}`,
        text,
        html,
      }),
    });
    if (!res.ok) {
      console.error("Names form email rejected", res.status, await res.text());
      return false;
    }
    return true;
  } catch (err) {
    console.error("Could not send names form email", err);
    return false;
  }
}

async function onGroupInvoiceOverdue(invoice) {
  const id = invoice.metadata.portal_invoice_id;
  const { data: row } = await supabase
    .from("invoices")
    .select("payer_name, business_name, payer_email, status, courses ( title )")
    .eq("id", id)
    .maybeSingle();
  if (!row || row.status === "paid" || row.status === "void") return;

  await alert(
    "Invoice overdue",
    `Invoice ${invoice.number || invoice.id} to ${row.business_name || row.payer_name} ` +
    `(${row.payer_email}) for ${(row.courses && row.courses.title) || "a course"} is past its due date ` +
    `and unpaid: ${((invoice.amount_due || 0) / 100).toFixed(2)} ${(invoice.currency || "").toUpperCase()}.`
  );
}

// ---------------------------------------------------------------
// an attempt failed — Stripe will keep retrying
// ---------------------------------------------------------------
async function onInvoiceFailed(invoice) {
  // The €150 discovery call: the person sees the failure in Learn and the
  // hourly job lets the held time go (mentorship-followup.mjs).
  if (isMentorshipCall(invoice)) return;
  // A BirdBox Mentorship 4-weekly payment: alert info@, ask them to update their card.
  if (mentorshipSubMeta(invoice)) {
    await onSubscriptionPaymentFailed(invoice);
    return;
  }
  // A monthly payment on an online course plan.
  if (onlinePlanMeta(invoice)) {
    await onOnlinePlanFailed(invoice);
    return;
  }
  if (isOnlineInstalment(invoice)) {
    await onOnlineInstalmentFailed(invoice, alert, false);
    return;
  }
  if (invoice.metadata?.kind === "plan_instalment") {
    await onPlanInstalmentFailed(invoice);
    return;
  }
  const reason =
    invoice.last_finalization_error?.message ||
    "Card declined — Stripe will retry";

  await supabase
    .from("payments")
    .update({ last_error: reason })
    .eq("stripe_invoice_id", invoice.id);

  if (invoice.metadata?.registration_id) {
    await flagOverdue(
      { registrationId: invoice.metadata.registration_id },
      `Balance declined ${new Date().toISOString().slice(0, 10)}`
    );
  }
}

// ---------------------------------------------------------------
// Stripe has given up retrying
// ---------------------------------------------------------------
async function onInvoiceGivenUp(invoice) {
  if (isMentorshipCall(invoice)) return;
  if (isOnlineInstalment(invoice)) {
    await onOnlineInstalmentFailed(invoice, alert, true);
    return;
  }
  if (isOnlineInvoice(invoice)) {
    await onOnlineInvoiceOverdue(invoice);
    return;
  }
  if (invoice.metadata?.portal_invoice_id) {
    if (invoice.metadata.kind === "plan_instalment") await onPlanInstalmentGivenUp(invoice);
    else await onGroupInvoiceOverdue(invoice);
    return;
  }

  const registrationId = invoice.metadata?.registration_id;
  if (!registrationId) return;

  await flagOverdue({ registrationId }, "Balance unpaid — retries exhausted");

  await supabase
    .from("payments")
    .update({
      status: "failed",
      last_error: "All retries exhausted — balance unpaid",
    })
    .eq("stripe_invoice_id", invoice.id);

  const { data: reg } = await supabase
    .from("registrations")
    .select("first_name, last_name, email")
    .eq("id", registrationId)
    .single();

  const who = reg
    ? `${reg.first_name} ${reg.last_name} (${reg.email})`
    : `registration ${registrationId}`;

  await alert(
    "Course balance unpaid — action needed",
    `${who} paid a deposit for ${invoice.metadata?.course_slug} but the ` +
    `balance has failed every retry and is still unpaid.\n\n` +
    `Amount outstanding: ${(invoice.amount_due / 100).toFixed(2)} ` +
    `${(invoice.currency || "").toUpperCase()}\n` +
    `Stripe invoice: ${invoice.id}\n\n` +
    `They have not been removed from the course — contact them or remove ` +
    `them manually.`
  );
}

// ---------------------------------------------------------------
// somebody tried and did not get through
// ---------------------------------------------------------------
//
// Two ways it happens. A card is declined at the last step — which is
// the common one, and the person is right there wanting to pay. Or
// the checkout expires because they walked away.
//
// Neither creates a registration, so without this there is no record
// anywhere on our side that they ever tried. Nothing is emailed from
// here: the hourly function waits to see whether they come back on
// their own first, because most people retry within minutes and an
// email in that window is just noise.

async function onCheckoutAbandoned(session) {
  await recordAbandoned(session, "the checkout expired");
}

// A payment intent carries no metadata of its own — no course, and
// often no email — so the checkout session it belongs to has to be
// found first. Two ways, because either can come back empty.
async function onPaymentFailed(intent) {
  let session = null;

  // The session id is on the intent itself on current API versions,
  // which is quicker and more reliable than searching for it.
  const reference = intent.payment_details?.order_reference;
  if (typeof reference === "string" && reference.startsWith("cs_")) {
    try {
      session = await stripe.checkout.sessions.retrieve(reference);
    } catch (err) {
      console.error("Could not read session", reference, err.message);
    }
  }

  // Older intents, and anything where that field is absent.
  if (!session) {
    try {
      const found = await stripe.checkout.sessions.list({
        payment_intent: intent.id,
        limit: 1,
      });
      session = found.data[0] || null;
    } catch (err) {
      console.error("Could not find a session for", intent.id, err.message);
    }
  }

  // A balance invoice failing is not somebody abandoning a checkout —
  // that has its own handling and its own retries.
  if (!session) {
    console.log("Payment failed with no checkout session — ignored", intent.id);
    return;
  }

  const why = intent.last_payment_error?.message ||
              intent.last_payment_error?.code ||
              "the payment was declined";

  // The session may have no email on it if they never got that far,
  // but the card they tried usually carries one.
  const fallbackEmail =
    intent.receipt_email ||
    intent.last_payment_error?.payment_method?.billing_details?.email ||
    null;

  await recordAbandoned(session, why, fallbackEmail);
}

async function recordAbandoned(session, reason, fallbackEmail) {
  const details = session.customer_details || {};
  const meta = session.metadata || {};

  const email = (details.email || session.customer_email || fallbackEmail || "").trim();

  // Say why rather than returning in silence. A record that never
  // appears is indistinguishable from a webhook that never fired,
  // and that difference cost an hour once already.
  if (!email) {
    console.log("Abandoned checkout has no email address — nothing to write to", session.id);
    return;
  }
  if (!meta.course_id) {
    console.log("Abandoned checkout carries no course — not one of ours", session.id);
    return;
  }

  const field = (key) =>
    session.custom_fields?.find((f) => f.key === key)?.text?.value?.trim();

  const [billingFirst, ...billingRest] = (details.name || "").trim().split(" ");
  const firstName = field("firstname") || billingFirst || null;
  const lastName = field("lastname") || billingRest.join(" ") || null;

  console.log("Recording abandoned checkout", {
    session: session.id, email, course: meta.course_slug || meta.course_id, reason,
  });

  // They may have tried twice and got through the second time, or
  // registered on another card. Either way there is nothing to chase.
  //
  // Only a registration that actually holds a place counts. A row
  // sitting at pending has not been paid for, so somebody in that
  // state whose card just failed is exactly who this is for — and a
  // cancelled or refunded one is not a place either.
  const { data: already } = await supabase
    .from("registrations")
    .select("id, payment_status")
    .eq("course_id", meta.course_id)
    .ilike("email", String(email).replace(/[%_\\]/g, "\\$&"))
    .eq("status", "active")
    .in("payment_status", ["paid_in_full", "deposit_paid"])
    .limit(1);

  if (already && already.length) {
    console.log("They already hold a place — nothing to chase", session.id);
    return;
  }

  // Keyed on the session, so a card retried three times leaves one
  // record rather than three.
  const { error } = await supabase.from("abandoned_checkouts").upsert({
    stripe_session_id: session.id,
    course_id: meta.course_id,
    email,
    first_name: firstName,
    last_name: lastName,
    // the language of the website they were booking on, for the reminder
    site_language: LANGUAGES.includes(meta.site_language) ? meta.site_language : null,
    abandoned_at: new Date().toISOString(),
  }, { onConflict: "stripe_session_id" });

  if (error) {
    console.error("Could not record the abandoned checkout", session.id, error.message);
    return;
  }

  console.log("Abandoned checkout recorded", {
    session: session.id, email, course: meta.course_slug, reason,
  });
}

// ---------------------------------------------------------------
// the participant's confirmation
// ---------------------------------------------------------------
// Exported so a free registration — a host claiming their place — gets
// exactly the same confirmation as anyone who paid. Two copies of this
// email would drift apart within a month.
// Returns "sent", "skipped" (no copy for this brand) or "failed", so
// the portal can say what happened. The checkout ignores the result.
// A booking whose confirmation could not even be attempted, or crashed
// part way: the person is registered but has not been told (step 4C,
// 30 Nov 2026). Resend refusing it already alerts below.
async function confirmationNotSent(email, courseId, why) {
  await alert("Confirmation email not sent",
    `The booking confirmation to ${email || "(no email address)"} for course ${courseId} was not sent: ${why}. ` +
    `They are registered, but have not been told. Send it from the portal or by hand.`);
}

// lang: "es" for a booking made on the Spanish site (Stripe metadata
// site_language, 14 Dec 2026); the email is written in English as before
// and translated just before sending (lib/email-lang.mjs).
export async function sendConfirmation({ courseId, email, firstName, option, balanceCents, online, planMonths, lang }) {
  const L = siteLang(lang);
  const dateLocale = L === "en" ? "en-GB" : L;
  if (!email) { await confirmationNotSent(email, courseId, "the booking has no email address"); return "failed"; }

  try {
    const { data: course } = await supabase
      .from("courses")
      .select("brand, level, type, title, workshop_focus, venue_name, address, city, country, starts_at, ends_at, timezone")
      .eq("id", courseId)
      .single();

    if (!course) {
      console.warn("No course found for confirmation email", courseId);
      await confirmationNotSent(email, courseId, "the course could not be found");
      return "failed";
    }

    const brandKey = String(course.brand || "").toLowerCase();
    const isWorkshop = String(course.type || "").toLowerCase() === "workshop";

    // Deliberately narrow. See the note at the top of this file.
    if (!SENDS_CONFIRMATION.includes(brandKey)) {
      console.log("No confirmation copy for this course type — skipped", {
        courseId, brand: brandKey, type: course.type,
      });
      return "skipped";
    }

    const key = process.env.RESEND_API_KEY;
    if (!key) {
      console.warn("No RESEND_API_KEY — confirmation not sent to", email);
      await confirmationNotSent(email, courseId, "the email service is not set up (no key)");
      return "failed";
    }

    const brand = BRAND[brandKey] || { name: "BirdBox Coaching", colour: "#2f7fd0" };
    const accent = brand.colour;
    const levelDigits = String(course.level == null ? "" : course.level).replace(/\D/g, "");
    const courseName = isWorkshop
      ? (course.title || brand.name + " Workshop")
      : brand.name + (levelDigits ? " — Level " + levelDigits : "");

    // Times as they read at the venue, whatever zone anybody is in.
    const clock = (iso) => {
      if (!iso) return null;
      try {
        return new Date(iso).toLocaleTimeString("en-GB", {
          hour: "2-digit", minute: "2-digit", hour12: false,
          timeZone: course.timezone || "UTC",
        });
      } catch { return null; }
    };

    const startClock = clock(course.starts_at);
    const endClock = clock(course.ends_at);

    // Arrive fifteen minutes before, which is what the pre-course
    // email says too.
    const arriveClock = course.starts_at
      ? clock(new Date(new Date(course.starts_at).getTime() - 15 * 60000).toISOString())
      : null;

    const workshopSchedule = startClock
      ? (endClock ? `${startClock} to ${endClock}.` : `Starts at ${startClock}.`) +
        (arriveClock ? ` Please arrive at ${arriveClock} so we can start on time.` : "")
      : "We will confirm the timings closer to the day.";
    const dates = formatDates(course, dateLocale);
    const place = [course.city, course.country && countryFull(course.country, dateLocale)].filter(Boolean).join(", ");
    const fullAddress = addressLine(course, dateLocale);

    // Manuals only exist for Level 1 today. For anything else the
    // section is left out rather than linking to an empty page.
    const manualUrl = (!isWorkshop && levelDigits === "1")
      ? SITE_URL + "/manuals/" + brandKey + "-l1/"
      : null;

    // Only mentioned when the enrolment actually worked. Promising
    // access that failed would be worse than saying nothing, and the
    // alert email means somebody is already fixing it.
    const onlineOk = online && online.status === "enrolled";
    const onlineName = onlineOk && online.label ? online.label : null;
    // Courses that have moved to birdboxcoaching.com/learn/ are not in the academy any more.
    const onSite = onlineOk && !!online.onSite;
    const LEARN_URL = "https://birdboxcoaching.com/learn/";
    const START_URL = onSite ? learnStartLink(email) : LEARN_URL;

    // Three hours in a gym needs rather less than two days in a
    // classroom: no ID, no manual, no lunch.
    const bring = isWorkshop
      ? [
          "Suitable clothes for training",
          "Water",
          "This confirmation email, printed or on your phone",
        ]
      : [
          "This confirmation email, printed or on your phone",
          "Government-issued photo ID",
          manualUrl ? "The course manual, with a pen — digital is fine, or print it if you prefer" : "A pen and something to write on",
          "Suitable clothes for training",
          "Snacks and fluids, and lunch if you are not going off site",
        ];
    if (!isWorkshop && brandKey === "tgc") bring.push("Gymnastics grips, if you use them");

    const balanceNote = option === "plan" && balanceCents > 0
      ? "Your first payment is made. The rest of the course fee will be taken automatically from the same card in " + (planMonths ? planMonths + " monthly payments" : "monthly payments") + ", starting one month from today. You will get a receipt each time."
      : option === "deposit" && balanceCents > 0
      ? "Your deposit is paid. The remaining balance will be charged automatically to the same card 14 days before the course."
      : null;

    // Day by day, as the days read at the venue (Nathan, 20 Nov 2026):
    // arrival 30 minutes before the start on day one (08:30) and 15
    // minutes before on the other days (08:45), the same hours
    // each day, an hour for lunch around 12:30.
    const dayStart = startClock || "09:00";
    const dayEnd = endClock || "17:00";
    const before = (hhmm, mins) => {
      const [h, m] = String(hhmm).split(":").map(Number);
      const t = (h * 60 + m - mins + 1440) % 1440;
      return String(Math.floor(t / 60)).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0");
    };
    const arrivalOn = (i) => before(dayStart, i === 0 ? 30 : 15);
    const checkIn = arrivalOn(0);
    const courseDays = (() => {
      if (!course.starts_at) return [];
      const tz = course.timezone || "UTC";
      const label = (d) => new Date(d).toLocaleDateString(dateLocale, { weekday: "long", day: "numeric", month: "long", timeZone: tz });
      const days = [];
      const end = new Date(course.ends_at || course.starts_at).getTime();
      for (let t = new Date(course.starts_at).getTime(); t <= end + 3600000 && days.length < 5; t += 86400000) {
        const l = label(t); if (!days.includes(l)) days.push(l);
      }
      return days;
    })();

    // Their learner area. One signed link logs them straight in (and sets
    // up the account the first time). What we say depends on whether they
    // already know BirdBox Learn from an online course, programming or
    // another seminar (Nathan, 20 Nov 2026).
    const history = await learnerHistory(email, { exceptCourseId: courseId }).catch(() => ({ any: false }));
    const welcome = history.any ? welcomeBack(history, course, L) : "";
    const LEARN_LINK = learnStartLink(email);
    // Nathan's wording, 20 Nov 2026
    const learnIntro = "Your learner area is on our website. Tap the button below, or click Log in at the top of our website, to go to BirdBox Learn. " +
      "Here you will see your registration for this course" + (manualUrl ? ", the course manual" : "") + " and the receipts for your payments.";
    const appNote = history.programming ? " It is the same login as the BirdBox Coaching app." : "";
    const learnHow = history.any
      ? "Everything is in one account under " + email + ". Tap the button to go straight in." + appNote
      : "This is your first course with us. Tap the button and you are logged straight in, no password needed. A box at the top lets you choose a password, so next time you log in with " + email + " and that password.";
    const learnOther = "Used a different email with us before? Reply to this email and we will join your accounts up.";
    // The supporting online course (TCC Level 2), folded into the Learn
    // section: it is already in their account. "Supporting", not "free":
    // it is included in their course price (Nathan, 20 Nov 2026).
    const onlineInLearn = online && online.status === "enrolled" && online.onSite
      ? brand.name + (levelDigits ? " Level " + levelDigits : "") + " online course" + (online.label ? " (" + online.label + ")" : "") +
        " is included in your course price. It is already in your BirdBox Learn account under Online courses."
      : "";

    // The free hoodie with a live seminar booked 27 Nov - 30 Dec 2026
    // (Nathan, 20 Nov 2026): they choose it in BirdBox Learn.
    const hoodie = !isWorkshop && await bookingEarnsHoodie(email, courseId);
    // A signed link: it sets up their BirdBox Learn account the first time
    // and logs them straight in, so there is no password to find.
    const HOODIE_URL = hoodie ? learnStartLink(email) : null;

    // Their lead coach, by name when one is assigned (Nathan, 20 Nov 2026)
    const { data: leads } = await supabase.from("course_staff")
      .select("staff(full_name)").eq("course_id", courseId).eq("role", "lead_coach").limit(1);
    const leadName = leads?.[0]?.staff?.full_name || null;
    const leadLine = (leadName ? "Your lead coach, " + leadName + "," : "Your lead coach") + " will be in touch with you before the course.";

    // Two weeks of TGC programming, free, for anyone who has never had
    // programming with us (Nathan, 23 Dec 2026). Last in the email, so the
    // booking details stay first.
    const trial = !history.programming;
    const TRIAL_URL = SITE_URL + "/tgc/trial/";
    const trialIntro = "While you wait for your course, try two weeks of our gymnastics programming. You follow the same sessions as our members, with demo videos to help you, and you choose the level that suits you each day.";
    const trialCoaches = "You can also ask our coaches questions, share your training videos for feedback and join the weekly group call.";
    const trialNoCard = "No card needed, and nothing is charged when the two weeks end.";

    const logo = await confirmLogo(brandKey);

    const subject = "You're registered — " + courseName +
      (place ? ", " + place : "") + ", " + dates;

    const text = [
      "Hi " + firstName + ",",
      "",
      "Thank you for registering. Your confirmation is below.",
      "",
      courseName.toUpperCase(),
      dates,
      course.venue_name || "",
      fullAddress,
      "",
      isWorkshop ? "WHAT WE ARE COVERING" : null,
      isWorkshop ? (course.workshop_focus || course.title || "") : null,
      isWorkshop ? "" : null,
      isWorkshop ? "ON THE DAY" : "COURSE SCHEDULE",
      isWorkshop ? workshopSchedule : null,
      ...(isWorkshop ? [] : courseDays.map((d, i) => d + ": " + "arrival " + arrivalOn(i) + ", " + dayStart + " to " + dayEnd + ", with a one-hour lunch break around 12:30")),
      isWorkshop || courseDays.length ? null : "Arrival " + checkIn + " on day one. " + dayStart + " to " + dayEnd + " each day, with a one-hour lunch break around 12:30.",
      "",
      // The free hoodie (bookings 27 Nov - 30 Dec 2026), straight after the
      // schedule so the offer is seen; Learn explains logging in (Nathan, 20 Nov 2026)
      hoodie ? "YOUR FREE HOODIE" : null,
      hoodie ? "This booking comes with a free hoodie from our shop, delivered to you at no cost. Choose your style, colour and size in BirdBox Learn: it is at the top of My seminars." : null,
      hoodie ? HOODIE_URL : null,
      hoodie ? "It is printed to order, so allow 2 to 3 weeks for delivery." : null,
      hoodie ? "" : null,
      "YOUR BIRDBOX LEARN ACCOUNT",
      welcome || null,
      learnIntro,
      onlineInLearn ? "Your supporting online course: " + onlineInLearn : null,
      learnHow,
      LEARN_LINK,
      learnOther,
      "",
      manualUrl ? "READING MATERIAL" : null,
      manualUrl ? manualUrl : null,
      manualUrl ? "Choose your language on that page." : null,
      manualUrl ? "" : null,
      onlineOk && !onSite ? "YOUR SUPPORTING ONLINE COURSE" : null,
      onlineOk && !onSite ? "Included in your course price" +
        (onlineName ? " (" + onlineName + ")" : "") + "." : null,
      onlineOk && !onSite ? "You will receive two separate emails from BirdBox Academy: one to set your password, and one confirming your access." : null,
      onlineOk && !onSite ? "In the academy it is listed as BirdBox Coaching Development Level " + levelDigits + " — this is the same course." : null,
      onlineOk && !onSite ? LMS_URL : null,
      onlineOk && !onSite ? "" : null,
      "WHAT TO BRING",
      ...bring.map((b) => "- " + b),
      "",
      balanceNote,
      balanceNote ? "" : null,
      leadLine,
      "",
      "Any questions, just reply to this email or contact " + REPLY_TO + ".",
      "",
      trial ? "TRAIN WITH US FREE FOR TWO WEEKS" : null,
      trial ? trialIntro : null,
      trial ? trialCoaches : null,
      trial ? TRIAL_URL : null,
      trial ? trialNoCard : null,
      trial ? "" : null,
      "BirdBox Coaching Limited",
      "19 Baggot Street Lower, Dublin 2, D02 X658, Ireland",
    ].filter((line) => line !== null).join("\n");

    const html = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;max-width:560px;margin:0 auto;padding:8px 4px;">
  ${logo ? `<p style="margin:0 0 22px;text-align:center;" align="center"><img src="cid:logo" alt="${esc(brand.name)}" width="240" style="width:240px;max-width:100%;height:auto;display:block;margin:0 auto;border:0;"></p>` : ""}
  <p>Hi ${esc(firstName)},</p>
  <p>Thank you for registering. Your confirmation is below.</p>

  <div style="border-left:3px solid ${accent};padding:2px 0 2px 14px;margin:24px 0;">
    <div style="font-weight:700;font-size:18px;">${esc(courseName)}</div>
    <div style="font-size:17px;">${esc(dates)}</div>
    ${course.venue_name ? `<div style="margin-top:6px;">${esc(course.venue_name)}</div>` : ""}
    <div style="color:#666;">${esc(fullAddress)}</div>
  </div>

  ${isWorkshop && (course.workshop_focus || course.title) ? `
  <h3 style="font-size:13px;letter-spacing:0.1em;text-transform:uppercase;color:#666;margin:28px 0 8px;">What we are covering</h3>
  <p style="margin:0;">${esc(course.workshop_focus || course.title)}</p>
  ` : ""}

  <h3 style="font-size:13px;letter-spacing:0.1em;text-transform:uppercase;color:#666;margin:28px 0 8px;">${isWorkshop ? "On the day" : "Course schedule"}</h3>
  ${isWorkshop
    ? `<p style="margin:0;">${esc(workshopSchedule)}</p>`
    : courseDays.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:15px;">
      ${courseDays.map((d, i) => `<tr>
        <td style="padding:8px 12px 8px 0;border-top:1px solid #e6e6e6;vertical-align:top;white-space:nowrap;"><strong>${esc(d)}</strong></td>
        <td style="padding:8px 0;border-top:1px solid #e6e6e6;vertical-align:top;">
          Arrival <strong>${esc(arrivalOn(i))}</strong><br>${esc(dayStart)} to ${esc(dayEnd)}<br>
          <span style="color:#666;">One-hour lunch break around 12:30</span>
        </td></tr>`).join("")}
    </table>`
    : `<p style="margin:0;">Arrival <strong>${esc(checkIn)}</strong> on day one. ${esc(dayStart)} to ${esc(dayEnd)} each day, with a one-hour lunch break around 12:30.</p>`}

  ${hoodie ? `
  <h3 style="font-size:13px;letter-spacing:0.1em;text-transform:uppercase;color:#666;margin:28px 0 8px;">Your free hoodie</h3>
  <p style="margin:0 0 12px;">This booking comes with a free hoodie from our shop, delivered to you at no cost. Choose your style, colour and size in BirdBox Learn: it is at the top of <strong>My seminars</strong>.</p>
  <p style="margin:0;">
    <a href="${HOODIE_URL}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:5px;">Choose my free hoodie</a>
  </p>
  <p style="color:#666;font-size:14px;margin:10px 0 0;">It is printed to order, so allow 2 to 3 weeks for delivery.</p>
  ` : ""}

  <h3 style="font-size:13px;letter-spacing:0.1em;text-transform:uppercase;color:#666;margin:28px 0 8px;">Your BirdBox Learn account</h3>
  ${welcome ? `<p style="margin:0 0 10px;"><strong>${esc(welcome)}</strong></p>` : ""}
  <p style="margin:0 0 10px;">${esc(learnIntro)}</p>
  ${onlineInLearn ? `<p style="margin:0 0 10px;"><strong>Your supporting online course:</strong> ${esc(onlineInLearn)}</p>` : ""}
  <p style="margin:0 0 12px;">${history.any
    ? `Everything is in one account under <strong>${esc(email)}</strong>. Tap the button to go straight in.${esc(appNote)}`
    : `This is your first course with us. Tap the button and you are logged straight in, no password needed. A box at the top lets you choose a password, so next time you log in with <strong>${esc(email)}</strong> and that password.`}</p>
  <p style="margin:0;">
    <a href="${LEARN_LINK}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:5px;">Go to BirdBox Learn</a>
  </p>
  <p style="color:#666;font-size:14px;margin:10px 0 0;">${esc(learnOther)}</p>

  ${manualUrl ? `
  <h3 style="font-size:13px;letter-spacing:0.1em;text-transform:uppercase;color:#666;margin:28px 0 8px;">Reading material</h3>
  <p style="margin:0 0 12px;">Your course manual is available in several languages:</p>
  <p style="margin:0;">
    <a href="${manualUrl}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:5px;">Open your course manual</a>
  </p>
  <p style="color:#666;font-size:14px;margin:10px 0 0;">Choose your language on that page. Digital is fine, or print it if you prefer.</p>
  ` : ""}

  ${onlineOk && !onSite ? `
  <h3 style="font-size:13px;letter-spacing:0.1em;text-transform:uppercase;color:#666;margin:28px 0 8px;">Your supporting online course</h3>
  <p style="margin:0 0 12px;">Included in your course price${onlineName ? ` (${esc(onlineName)})` : ""}. You will receive two more emails from BirdBox Academy — one to set your password, and one confirming your access.</p>
  <p style="margin:0;">
    <a href="${LMS_URL}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:5px;">Go to BirdBox Academy</a>
  </p>
  <p style="color:#666;font-size:14px;margin:10px 0 0;">In the academy it is listed as <strong>BirdBox Coaching Development Level ${esc(levelDigits)}</strong> — this is the same course.</p>
  ` : ""}

  <h3 style="font-size:13px;letter-spacing:0.1em;text-transform:uppercase;color:#666;margin:28px 0 8px;">What to bring</h3>
  <ul style="margin:0;padding-left:20px;">
    ${bring.map((b) => `<li style="margin-bottom:4px;">${esc(b)}</li>`).join("")}
  </ul>

  ${balanceNote ? `<p style="background:#f4f4f4;border-radius:5px;padding:12px 14px;margin:24px 0 0;font-size:15px;">${esc(balanceNote)}</p>` : ""}

  <p style="margin:28px 0 0;">${esc(leadLine)}</p>
  <p style="margin:12px 0 0;">Any questions, just reply to this email or contact
    <a href="mailto:${REPLY_TO}" style="color:${accent};">${REPLY_TO}</a>.</p>

  ${trial ? `
  <div style="background:#f4f4f4;border-radius:8px;padding:20px 20px 18px;margin:32px 0 0;">
    <h3 style="font-size:18px;line-height:1.3;color:#1a1a1a;margin:0 0 8px;">Train with us free for two weeks</h3>
    <p style="margin:0 0 10px;">${esc(trialIntro)}</p>
    <p style="margin:0 0 14px;">${esc(trialCoaches)}</p>
    <p style="margin:0;">
      <a href="${TRIAL_URL}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:5px;">Start my two free weeks</a>
    </p>
    <p style="color:#666;font-size:14px;margin:10px 0 0;">${esc(trialNoCard)}</p>
  </div>
  ` : ""}

  <p style="color:#888;font-size:13px;margin-top:32px;border-top:1px solid #e0e0e0;padding-top:16px;">
    BirdBox Coaching Limited · 19 Baggot Street Lower, Dublin 2, D02 X658, Ireland
  </p>
</div>`;

    // In the language they booked in; the English email if any line of it
    // has no translation yet, and the office is told which (14 Dec 2026).
    const out = localise({ subject, text, html }, L,
      [course.title, course.venue_name, fullAddress, course.workshop_focus, courseName, leadName, firstName, email, place]);
    if (out.missing.length) {
      await alert(langName(L) + " confirmation sent in English",
        `The confirmation to ${email} for ${courseName} went out in English because these lines have no ${langName(L)} yet (add them to i18n/${L}.json):\n\n` + out.missing.join("\n"));
    }

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.CONFIRM_FROM || process.env.ALERT_FROM || REPLY_TO,
        to: [email],
        reply_to: REPLY_TO,
        subject: out.subject,
        text: out.text,
        html: out.html,
        ...(logo ? { attachments: [logo] } : {}),
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      console.error("Confirmation email rejected", res.status, body);
      await alert(
        "Confirmation email not delivered",
        `The confirmation to ${email} for ${courseName} was rejected by ` +
        `Resend (${res.status}). They are registered, but have not been ` +
        `told. Response: ${body}`
      );
      return "failed";
    }
    return "sent";
  } catch (err) {
    console.error("Could not send confirmation email", email, err);
    await confirmationNotSent(email, courseId, `the email could not be built or sent (${String(err?.message || err).slice(0, 200)})`);
    return "failed";
  }
}

// The address field is typed by hand and often already contains the
// city and country. Only add what is missing, so we do not end up
// with "Kirchstraße 18, 80999 München, Germany, Munich, DE".
function addressLine(course, locale = "en-GB") {
  const address = String(course.address || "").trim();
  const seen = address.toLowerCase();
  const parts = address ? [address] : [];
  if (course.city && !seen.includes(String(course.city).trim().toLowerCase())) parts.push(String(course.city).trim());
  // the country written out (Nathan, 14 Dec 2026: "Spain", not "ES"),
  // unless the typed address already names it
  const code = String(course.country || "").trim();
  if (code) {
    const names = [countryFull(code, "en-GB"), countryFull(code, locale)].map((n) => n.toLowerCase());
    const named = names.some((n) => seen.includes(n)) || new RegExp("\\b" + code + "\\b", "i").test(address);
    if (!named) parts.push(countryFull(code, locale));
  }
  return parts.join(", ");
}

// "ES" -> "Spain" (or "España" for a Spanish email); a full name stays as it is
function countryFull(code, locale = "en-GB") {
  const c = String(code || "").trim();
  if (!/^[A-Za-z]{2}$/.test(c)) return c;
  const iso = c.toUpperCase() === "UK" ? "GB" : c.toUpperCase();
  try { return new Intl.DisplayNames([locale], { type: "region" }).of(iso) || c; } catch { return c; }
}

// Sunday 25 January 2026 · 25–26 July 2026 · 30 July – 1 August 2026
function formatDates(course, locale = "en-GB") {
  const zone = course.timezone || "UTC";
  const long = { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: zone };
  const start = new Date(course.starts_at);
  const startStr = start.toLocaleDateString(locale, long);
  if (!course.ends_at) return startStr;

  const end = new Date(course.ends_at);
  const dayIn = (d) => d.toLocaleDateString("en-GB", { timeZone: zone });
  if (dayIn(start) === dayIn(end)) return startStr;

  const part = (d, opts) => d.toLocaleDateString(locale, { ...opts, timeZone: zone });
  const sameMonth =
    part(start, { month: "long", year: "numeric" }) ===
    part(end, { month: "long", year: "numeric" });

  if (sameMonth && String(locale).startsWith("ko")) {
    // Korean: "2027년 3월 20일~21일"
    return part(end, { year: "numeric", month: "long" }) + " " + part(start, { day: "numeric" }) + "~" + part(end, { day: "numeric" });
  }
  if (sameMonth && String(locale).toLowerCase().startsWith("zh")) {
    // Chinese: "2027年3月20日至21日"
    return part(end, { year: "numeric", month: "long" }) + part(start, { day: "numeric" }) + "至" + part(end, { day: "numeric" });
  }
  if (sameMonth && String(locale).startsWith("ja")) {
    // Japanese: "2027年3月20日〜21日"
    return part(end, { year: "numeric", month: "long" }) + part(start, { day: "numeric" }) + "〜" + part(end, { day: "numeric" });
  }
  if (sameMonth) {
    // German writes the day with a full stop: "20.–21. März 2027"
    return part(start, { day: "numeric" }) + (String(locale).startsWith("de") ? "." : "") + "–" +
           part(end, { day: "numeric", month: "long", year: "numeric" });
  }
  return part(start, { day: "numeric", month: "long" }) + " – " +
         part(end, { day: "numeric", month: "long", year: "numeric" });
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------------------------------------------------------------
// helpers
// ---------------------------------------------------------------

// Sends only if RESEND_API_KEY is set. Until an email provider is
// wired up this logs instead, so nothing silently breaks.
async function alert(subject, body) {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.warn("ALERT (no email provider configured):", subject, body);
    return;
  }
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.ALERT_FROM || "alerts@birdboxcoaching.com",
        to: [ALERT_EMAIL],
        subject: "[BirdBox] " + subject,
        text: body,
      }),
    });
  } catch (err) {
    console.error("Could not send alert email:", err);
  }
}

// The payments.status enum is not one I can see from here, so if the
// value is rejected the row is written without it and the column
// default applies. A missing payment row must never lose a paid
// registration, so failures are logged rather than thrown.
async function addPayment(row) {
  const { error } = await supabase.from("payments").insert(row);
  if (!error) return;

  const { status, ...withoutStatus } = row;
  const retry = await supabase.from("payments").insert(withoutStatus);
  if (retry.error) {
    console.error("Could not write payment row", row, retry.error);
  }
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

export const config = { path: "/api/stripe-webhook" };

export default watch("stripe-webhook", __watched);
export { rememberLanguage as _rememberLanguageForTest }; // for the local checks (.emailtest)
