// netlify/lib/tee.mjs
//
// The "Class of" learner tee added to a payment (Nathan, 23 Dec 2026): the
// seminar tee with a TGC or TCC Level 1 or 2 seminar booking, the online
// course tee with the TGC or TCC Level 1 online course. EUR 29 including
// VAT, plus postage, the same price as in BirdBox Learn. Always paid today,
// whatever plan the course itself is on. They choose the size and give the
// address in Learn afterwards (learn-tee.mjs), and the order then goes to
// Printful, as the free hoodie does.
//
// Which tees exist, their pictures and ids: /shop/learner-tees.js, the same
// list Learn and the shop use. No tee for that year in the list, no offer.
//
// VAT: a tee is goods posted to the buyer, so it is taxed where it is
// DELIVERED: not the seminar's venue, and asked for separately from the
// online course's country. A country with no vat_rates row has no VAT. The
// price shown includes VAT; Stripe adds our rates on top, so the net
// amounts are worked out to land on exactly the price shown (netPair).
//
// THE MONEY is kept in tee_orders only, never in the seminar's or online
// course's own records. A payment that also bought a tee is marked so
// refunds of the seminar give back the seminar's share alone.

import Stripe from "stripe";
import { db, sendMail, esc } from "./directory.mjs";
import { localise } from "./email-lang.mjs";
import "../../shop/learner-tees.js";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const LIST = globalThis.BB_LEARNER_TEES;

export const WITH_TEE = "with_tee"; // payments.kind when the payment also bought a tee (and no online course)
const NAME = { tgc: "TGC", tcc: "TCC" };
const digits = (v) => String(v == null ? "" : v).replace(/\D/g, "");

// Including VAT. The euro price is the one in learner-tees.js; the others
// are that at the December 2026 exchange rate, rounded. Postage covers what
// Printful charges for one tee (printful.com/shipping, 23 Dec 2026: EU 4.49,
// UK 4.39, USA 4.69, Japan 4.49, Australia/NZ 6.79, Canada 7.99, Norway/
// Switzerland/Iceland 9.29, elsewhere 10.99 euro).
//
// The UK is left out for now: a tee posted to the UK owes UK VAT from the
// first sale, and we have no UK rate in vat_rates (we are not registered
// there). Set UK to true once Kristine has settled it. Until then UK buyers
// order it from the shop in Learn, as before.
const UK = false;
const PRICES = {
  EUR: { near: 550, mid: 900, far: 1200 },
  ...(UK ? { GBP: { tee: 2500, near: 500, mid: 800, far: 1000 } } : {}),
  USD: { tee: 3200, near: 600, mid: 1000, far: 1300 },
  AUD: { tee: 4800, near: 900, mid: 1500, far: 2000 },
  CAD: { tee: 4500, near: 850, mid: 1400, far: 1900 },
};
const NEAR = "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK US JP".split(" ").concat(UK ? ["GB"] : []);
const MID = "AU NZ CA".split(" ");
const FAR = "CH NO IS MX BR AR CL CO PE UY KR SG HK TW TH MY PH ID IN AE SA QA KW BH OM IL TR ZA EG MA".split(" ");
const zone = (c) => (NEAR.includes(c) ? "near" : MID.includes(c) ? "mid" : FAR.includes(c) ? "far" : null);

// ---------------------------------------------------------------
// before paying
// ---------------------------------------------------------------

function offer(key, label, currency) {
  const t = LIST.tees[key], p = PRICES[String(currency || "").toUpperCase()];
  if (!t || !p) return null;
  return { key, label, shirt: t.shirt, price_cents: p.tee || Math.round(t.price * 100), postage: { near: p.near, mid: p.mid, far: p.far } };
}

export function seminarTee(course) {
  const brand = String(course.brand || "").toLowerCase(), level = digits(course.level);
  if (course.type !== "live_seminar" || !NAME[brand] || !["1", "2"].includes(level)) return null;
  const year = String(course.starts_at || "").slice(0, 4);
  return offer(`${brand}-${level}-${year}`, `${NAME[brand]} Level ${level} Tee · Class of ${year}`, course.currency);
}

export function onlineTee(brand, level, currency, now = new Date()) {
  const b = String(brand || "").toLowerCase(), year = String(now.getUTCFullYear());
  if (!NAME[b] || digits(level) !== "1") return null;
  return offer(`${b}-online-${year}`, `${NAME[b]} Online Tee · Class of ${year}`, currency);
}

// What a page needs to show it and add it up.
export function teeForPage(t) {
  if (!t) return null;
  const item = LIST.tees[t.key];
  return {
    label: t.label, shirt: t.shirt, price_cents: t.price_cents, postage: t.postage,
    zones: { near: NEAR, mid: MID, far: FAR },
    back: LIST.picture(item, "back"), front: LIST.picture(item, "front"),
  };
}

// Two net amounts that come to exactly `tee` and `post` together once VAT is
// added to each and rounded. A few totals cannot be hit with one split of the
// cents, so the split moves until one does; the total never changes.
export function netPair(tee, post, percent) {
  if (!percent) return [tee, post];
  const gross = (n) => n + Math.round(n * percent / 100);
  const a0 = Math.round(tee / (1 + percent / 100)), b0 = Math.round(post / (1 + percent / 100));
  for (let d = 0; d <= 3; d++) {
    for (let i = -d; i <= d; i++) for (let j = -d; j <= d; j++) {
      if (gross(a0 + i) + gross(b0 + j) === tee + post) return [a0 + i, b0 + j];
    }
  }
  return [a0, b0];
}

// `asked` is what the page sent: { country }. `vat` is vatList(). The price
// and postage are always worked out here, never taken from the page.
export function quoteTee({ tee, asked, currency, lang, vat }) {
  if (!tee) return { error: "The tee cannot be added to this booking." };
  const country = String(asked.country || "").toUpperCase();
  const z = zone(country);
  if (!z) return { error: "Choose the country to post your tee to." };
  const rate = (vat || []).find((v) => v.code === country) || null;
  const post = tee.postage[z];
  const [teeNet, postNet] = netPair(tee.price_cents, post, rate ? rate.rate : 0);
  const say = (s) => localise({ text: s }, lang).text;
  const line = (name, cents, description) => ({
    quantity: 1,
    price_data: { currency: currency.toLowerCase(), unit_amount: cents,
      product_data: { name, description, metadata: { part: "tee" } } },
    ...(rate ? { tax_rates: [rate.id] } : {}),
  });
  return {
    country, percent: rate ? rate.rate : 0, gross: tee.price_cents + post,
    lines: [
      line(tee.label, teeNet, say("You choose your size and give your address in BirdBox Learn after paying.")),
      line(say("Postage for your tee"), postNet),
    ],
    metadata: { tee: JSON.stringify({ key: tee.key, country, percent: rate ? rate.rate : 0 }), tee_label: tee.label },
    // on the card payment, so the sales page can tell the tee's money apart
    intentMetadata: { tee_gross: String(tee.price_cents + post), tee_label: tee.label },
  };
}

// ---------------------------------------------------------------
// after paying (stripe-webhook.mjs, online-checkout.mjs)
// ---------------------------------------------------------------

export function readTee(meta) {
  if (!meta || !meta.tee) return null;
  return { ...JSON.parse(meta.tee), label: meta.tee_label || "Tee" };
}

// What the tee and its postage really came to on this checkout, from Stripe.
export async function teeShare(session) {
  const lines = await stripe.checkout.sessions.listLineItems(session.id, { limit: 10, expand: ["data.price.product"] });
  const mine = lines.data.filter((l) => l.price?.product?.metadata?.part === "tee");
  if (!mine.length) throw new Error("the tee is missing from the checkout " + session.id);
  return {
    gross: mine.reduce((n, l) => n + l.amount_total, 0),
    tax: mine.reduce((n, l) => n + (l.amount_tax || 0), 0),
  };
}

// The card payment behind a checkout. A monthly plan's checkout has only an
// invoice, whose payment is looked up when a refund needs it.
const idOf = (x) => (x && typeof x === "object" ? x.id : x) || null;

// Record the tee and tell them how to choose the size. Safe to run twice
// (Stripe redelivers). Never throws: the booking stands whatever happens.
export async function completeTee({ full, tee, share, registrationId, onlineSaleId, email, firstName, lastName, lang, learnLink, alert }) {
  const who = `${firstName || ""} ${lastName || ""} (${email})`.trim();
  try {
    let { data: row, error } = await db.from("tee_orders").select("id, email_sent_at").eq("stripe_session_id", full.id).maybeSingle();
    if (error) throw new Error("tee_orders: " + error.message);
    if (!row) {
      const made = await db.from("tee_orders").insert({
        stripe_session_id: full.id, stripe_payment_intent_id: idOf(full.payment_intent), stripe_invoice_id: idOf(full.invoice),
        registration_id: registrationId || null, online_sale_id: onlineSaleId || null,
        email: String(email).trim().toLowerCase(), name: `${firstName || ""} ${lastName || ""}`.trim(), site_language: lang || null,
        tee_key: tee.key, label: tee.label, country: tee.country,
        currency: String(full.currency || "").toUpperCase(), paid_cents: share.gross, tax_cents: share.tax,
      }).select("id, email_sent_at").single();
      if (made.error && made.error.code === "23505") return; // the other delivery got there first
      if (made.error) throw new Error("tee_orders: " + made.error.message);
      row = made.data;
    }
    if (row.email_sent_at) return;
    if (await sendChooseEmail({ email, firstName, label: tee.label, lang, link: learnLink })) {
      await db.from("tee_orders").update({ email_sent_at: new Date().toISOString() }).eq("id", row.id);
    } else {
      await alert("Tee sold, email not sent", `${who} bought a ${tee.label}, but the email asking for their size did not send. They can still choose it in BirdBox Learn.`);
    }
  } catch (err) {
    console.error("tee failed", full.id, err);
    await alert("Tee paid for but NOT saved",
      `${who} paid for a ${tee.label} with their course, but it could not be saved:\n\n${err.message}\n\n` +
      `The course is fine. Ask them for a size and address, and order it by hand. Stripe session ${full.id}.`);
  }
}

async function sendChooseEmail({ email, firstName, label, lang, link }) {
  const first = String(firstName || "").trim();
  const out = localise({
    subject: "Choose the size of your tee",
    text: [first ? `Hi ${first},` : "Hi,", "", "Thank you for your order. This tee is paid for, postage included:", "", label, "",
      "Tell us your size and where to send it in BirdBox Learn:", "", link, "",
      "Your tee is printed to order, so please allow 2 to 3 weeks once you have chosen.", "",
      "Any questions, just reply to this email.", "", "BirdBox Coaching"].join("\n"),
    html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;max-width:560px">
<p>${first ? `Hi ${esc(first)},` : "Hi,"}</p><p>Thank you for your order. This tee is paid for, postage included:</p>
<p style="border-left:3px solid #4FA8DE;padding-left:14px"><strong>${esc(label)}</strong></p>
<p><a href="${esc(link)}" style="display:inline-block;background:#1a1a1a;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:5px">Choose my size</a></p>
<p>Your tee is printed to order, so please allow 2 to 3 weeks once you have chosen.</p>
<p>Any questions, just reply to this email.</p><p>BirdBox Coaching</p></div>`,
  }, lang, [label, first]);
  if (out.missing.length) console.error("tee email sent in English to", email, "— no translation yet for:", out.missing);
  return sendMail({ to: email, subject: out.subject, text: out.text, html: out.html });
}

// ---------------------------------------------------------------
// the seminar is cancelled (course-admin.mjs)
// ---------------------------------------------------------------
// A "Class of" tee for a seminar they will not be at: refunded with its
// postage if it has not gone to print. Returns null (no tee), or
// { refunded: cents } or { printing: true } or { problem }.
export async function cancelTee(registrationId) {
  const { data: rows, error } = await db.from("tee_orders").select("*").eq("registration_id", registrationId);
  if (error) return { problem: "their tee could not be checked (" + error.message + ")" };
  const row = (rows || []).find((r) => r.status !== "refunded");
  if (!row) return null;
  if (row.status !== "paid") return { printing: true };
  // Held first, so it cannot be sent to print while it is being refunded.
  const { data: held } = await db.from("tee_orders").update({ status: "refunding" }).eq("id", row.id).eq("status", "paid").select("id").maybeSingle();
  if (!held) return { printing: true };
  try {
    const refund = await stripe.refunds.create({
      payment_intent: row.stripe_payment_intent_id, amount: row.paid_cents, reason: "requested_by_customer",
      metadata: { part: "tee", tee_order_id: row.id },
    }, { idempotencyKey: "tee-refund-" + row.id });
    await db.from("tee_orders").update({ status: "refunded", stripe_refund_id: refund.id, refunded_at: new Date().toISOString() }).eq("id", row.id);
    return { refunded: row.paid_cents, currency: row.currency };
  } catch (err) {
    await db.from("tee_orders").update({ status: "paid" }).eq("id", row.id);
    return { problem: `their tee (${(row.paid_cents / 100).toFixed(2)} ${row.currency}) could not be refunded: ${err.message}. Refund it by hand` };
  }
}

// ---------------------------------------------------------------
// choosing it in Learn (learn-tee.mjs)
// ---------------------------------------------------------------
async function printful(path, opts = {}) {
  const key = process.env.PRINTFUL_API_KEY;
  if (!key) throw new Error("The shop is not connected.");
  const res = await fetch("https://api.printful.com" + path, {
    ...opts, headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const m = body?.error?.message || body?.result;
    throw new Error(typeof m === "string" ? m : "Printful " + res.status);
  }
  return body.result;
}

// The sizes of one tee, as Printful holds them: [{ size, id }].
export async function teeSizes(key) {
  const t = LIST.tees[key];
  if (!t) return [];
  const p = await printful("/sync/products/@" + t.id);
  const order = t.sizes || LIST.sizes;
  return (p.sync_variants || [])
    .filter((v) => !v.is_ignored && v.synced !== false && (!v.availability_status || /active/i.test(v.availability_status)) && order.includes(v.size))
    .map((v) => ({ size: v.size, id: v.id }))
    .sort((a, b) => order.indexOf(a.size) - order.indexOf(b.size));
}

export const teePictures = (key) => {
  const t = LIST.tees[key];
  return t ? { shirt: t.shirt, back: LIST.picture(t, "back"), front: LIST.picture(t, "front") } : {};
};

// the seminar and online tees that can be sold now, to check the Printful link
export const sellableTees = () => Object.keys(LIST.tees).filter((k) => {
  const y = Number(k.slice(-4));
  return /^(tgc|tcc)-(1|2|online)-\d{4}$/.test(k) && y >= new Date().getUTCFullYear();
});

export async function placeTeeOrder({ order, variantId, recipient }) {
  return printful("/orders?confirm=true", {
    method: "POST",
    body: JSON.stringify({
      external_id: "tee-" + String(order.id).replace(/-/g, "").slice(0, 28), // the same id again is refused: never two
      shipping: "STANDARD", recipient, items: [{ sync_variant_id: Number(variantId), quantity: 1 }],
    }),
  });
}
