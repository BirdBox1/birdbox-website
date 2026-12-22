// netlify/functions/learn-account.mjs
//
// The Programming and Receipts tabs of BirdBox Learn (Nathan, 1 Nov 2026).
// Signed in with the Learn login (Authorization: Bearer <token>), which is
// the same login as the Train app.
//
// GET  ?part=programming  -> { plans, blocks }
// GET  ?part=receipts     -> { receipts }
// POST { action: "portal", subscription }  -> { url }
// POST { action: "change_plan", subscription, tier }  -> { url }  tiers 1-3
// POST { action: "move_start", tier }   -> { url }  a CoachRx athlete's offer
// POST { action: "move_trial" }         -> { ok }   they take the trial instead
// POST { action: "move_free" }          -> { ok }   a free Tier 1 account, no card
// POST { action: "move_upgrade", tier } -> { ok }   a reduced upgrade, 40 days
// POST { action: "comeback_start" }     -> { url }  a past member's offer: Tier 2
//                                                    for €35, the first 7 days free;
//                                                    or an offer from the Offers page
// GET  ?part=programming&offer=<code>  a group link: the offer is made for them
// POST { action: "invoice", charge, company?, vat? }  -> { pdf, filename }
// GET  ?part=me           -> { known }   false: directory-only login
// GET  ?part=discounts    -> { discounts, name }   their Level 1 50% offers
// POST { action: "seminar_pass", brand }  -> { pass, url }
// POST { action: "online_offer", brand }  -> { url }
//
// Programming comes from the app's own records (schema train). Receipts are
// every successful payment on BirdBox's Stripe account made by a customer
// with this login's email: seminars, online courses, programming, blocks,
// T-shirts and gift cards alike. Nothing here changes a course, a plan or a
// payment; "portal" only opens Stripe's own page for one of their plans.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { LANGUAGES } from "../../i18n/core.js"; // the website's translated languages
import { shopOrders, shopInvoice } from "../lib/shop-orders.mjs";
import Stripe from "stripe";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { randomBytes } from "node:crypto";
import { db, json, userFrom } from "../lib/directory.mjs";
import { knownToBirdBox } from "../lib/known.mjs";
import { BRANDS, discountsFor, lockedName, makePass, passUsed, PASS_PERCENT } from "../lib/learn-pass.mjs";
import { shopFor } from "../lib/programming-shop.mjs";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
// Where Stripe sends them back to: the Spanish Learn page when they came
// from it (X-BB-Lang, 14 Dec 2026). Set at the start of each request; a
// function instance handles one request at a time.
let LANG_PREFIX = "";
const site = (path) => "https://www.birdboxcoaching.com" + LANG_PREFIX + path;
const train = () => db.schema("train");

// the plan names the buyer saw (train.stripe_prices labels), as on the
// TGC programming page (Nathan, 6 Nov 2026)
const TIER = {
  1: "Gymnastics",
  2: "Gymnastics + Community",
  3: "Gymnastics + 1:1 Feedback",
  4: "BirdBox Bespoke 1:1",
  5: "BirdBox Full Programme 1:1",
  6: "Block",
  7: "Block with feedback",
};

const __watched = async (req, context) => {
  LANG_PREFIX = LANGUAGES.includes(req.headers.get("x-bb-lang")) ? "/" + req.headers.get("x-bb-lang") : "";
  const user = await userFrom(req);
  if (!user) return json({ error: "Please log in again." }, 401);
  const email = String(user.email || "").trim().toLowerCase();

  try {
    if (req.method === "GET") {
      const q = new URL(req.url).searchParams;
      const part = q.get("part");
      // all at once rather than one after another: the tab was slow (Nathan, 7 Nov 2026)
      if (part === "programming") {
        const [mine, staff, shop, trial_ok, move, comeback, one_to_one] = await Promise.all([
          programming(user, email), isStaff(user),
          athleteOf(user, email).then((a) => shopFor(context, a, String(q.get("country") || "").toUpperCase())),
          trialOk(user, email), moveOfferView(email), claimLink(user, email, q.get("offer")).then(() => comebackView(user, email)), oneToOneView(email),
        ]);
        return json({ ...mine, staff, shop, trial_ok, move, comeback: move ? null : comeback, one_to_one });
      }
      if (part === "receipts") {
        // course payments (Stripe) and shop orders (Ecwid), newest first
        const [paid, shop] = await Promise.all([receipts(email), shopOrders(email)]);
        return json({ receipts: [...paid, ...shop].sort((a, b) => b.date.localeCompare(a.date)) });
      }
      // a directory-only login (no BirdBox record yet) sees only their listing
      if (part === "me") return json({ known: (await isStaff(user)) || (await knownToBirdBox(email)) });
      if (part === "discounts") {
        const name = await lockedName(user, email);
        return json({ discounts: await discountsFor(user, email), percent: PASS_PERCENT,
          // a name already on a BirdBox certificate is the one every new certificate uses
          certificate_name: name?.from === "certificate" ? `${name.first} ${name.last}` : null });
      }
      return json({ error: "Which part?" }, 400);
    }
    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      if (body.action === "portal") return portal(user, email, String(body.subscription || ""), String(body.only || ""));
      if (body.action === "change_plan") return changePlan(user, email, String(body.subscription || ""), Number(body.tier));
      if (body.action === "keep_plan") return keepPlan(user, email, String(body.subscription || ""));
      if (body.action === "move_start") return moveStart(email, Number(body.tier), context);
      if (body.action === "move_trial") return moveTrial(email);
      if (body.action === "move_free") return moveFree(user, email);
      if (body.action === "move_upgrade") return moveUpgrade(user, email, Number(body.tier));
      if (body.action === "comeback_start") return comebackStart(user, email, context);
      if (body.action === "invoice") return invoice(email, body);
      if (body.action === "shop_invoice") { const r = await shopInvoice(email, body.order); return json(r, r.error ? 404 : 200); }
      if (body.action === "seminar_pass") return seminarPass(user, email, String(body.brand || ""));
      if (body.action === "online_offer") return onlineOffer(user, email, String(body.brand || ""));
      return json({ error: "Unknown action" }, 400);
    }
    return json({ error: "Use GET or POST" }, 405);
  } catch (e) {
    console.error("learn-account:", e.message);
    return json({ error: "Something went wrong. Try again in a minute, or write to info@birdboxcoaching.com." }, 500);
  }
};

// The free fortnight is only for someone who has never had programming
// with us: no plan, block or trial, ever (the app's start_trial refuses
// anyone else too).
async function trialOk(user, email) {
  const a = await athleteOf(user, email);
  if (!a) return true;
  const { data: me } = await train().from("athletes").select("trial_started_at").eq("id", a.id).maybeSingle();
  if (me?.trial_started_at) return false;
  const { count: e } = await train().from("enrolments").select("id", { count: "exact", head: true }).eq("athlete_id", a.id);
  const { count: p } = await train().from("purchases").select("id", { count: "exact", head: true }).eq("athlete_id", a.id);
  return !(e || p);
}

async function isStaff(user) {
  const { data } = await db.from("staff").select("id").eq("id", user.id).eq("active", true).maybeSingle();
  return !!data;
}

// their athlete record in the app: by login, then by email
async function athleteOf(user, email) {
  const { data: byId } = await train().from("athletes").select("id, email").eq("id", user.id).maybeSingle();
  if (byId) return byId;
  const { data: byEmail } = await train().from("athletes").select("id, email").ilike("email", String(email).replace(/[%_\\]/g, "\\$&")).limit(1);
  return byEmail?.[0] || null;
}

async function programming(user, email) {
  const a = await athleteOf(user, email);
  if (!a) return { plans: [], blocks: [] };

  const { data: enr } = await train().from("enrolments")
    .select("id, tier, status, start_date, end_date, stripe_subscription_id, is_trial, coach_id, paused_for_purchase, pause_until, tracks(name, brand)")
    .eq("athlete_id", a.id)
    .in("status", ["consulting", "active", "past_due", "paused"])
    .order("created_at", { ascending: false });

  const coachIds = [...new Set((enr || []).map((e) => e.coach_id).filter(Boolean))];
  const coaches = new Map();
  if (coachIds.length) {
    const { data } = await db.from("staff").select("id, full_name").in("id", coachIds);
    for (const s of data || []) coaches.set(s.id, s.full_name);
  }

  // A 1:1 place waiting to be started and paid (Nathan, 27 Nov 2026:
  // Anna-Lena). Her programme was set up ahead so her coach can write it,
  // but until she pays it is not a plan she has: listed, it read "Given by
  // BirdBox, no payments" above her Start card. Left off until she pays;
  // the Start card shows it instead.
  const { data: placeWaiting } = email ? await train().from("applications")
    .select("tier, brand, offer").ilike("email", email.replace(/[%_\\]/g, "\\$&"))
    .eq("status", "accepted").not("pay_code", "is", null).limit(5) : { data: [] };
  // one that opens later (Nathan, 17 Dec 2026) leaves their plan as it is until then
  const opened = (placeWaiting || []).filter((w) => !(w.offer?.open_at && Date.parse(w.offer.open_at) > Date.now()));
  const waits = (e) => !e.stripe_subscription_id && !e.is_trial && opened.some((w) =>
    Number(w.tier) === e.tier && String(w.brand || "tgc").toLowerCase() === String(e.tracks?.brand || "tgc").toLowerCase());

  const plans = [];
  const blocks = [];
  for (const e of enr || []) {
    if (waits(e)) continue;
    const base = {
      name: e.is_trial ? "Two-week free trial" : TIER[e.tier] || e.tracks?.name || "Programming",
      programme: e.tracks?.name || null,
      brand: String(e.tracks?.brand || "tgc").toLowerCase(),
      coach: coaches.get(e.coach_id) || null,
      started: e.start_date,
      ends: e.end_date,
      status: e.status,
    };
    if (e.tier === 6 || e.tier === 7) { blocks.push(base); continue; }
    // given by BirdBox: a plan with no subscription behind it, not a trial
    const plan = { ...base, tier: e.tier, subscription: e.stripe_subscription_id || null, trial: !!e.is_trial,
      given: !e.stripe_subscription_id && !e.is_trial,
      // paused while they do a block: no plan change until it comes back
      paused_until: e.paused_for_purchase ? e.pause_until : null };
    if (e.stripe_subscription_id) {
      try {
        const s = await stripe.subscriptions.retrieve(e.stripe_subscription_id);
        const item = s.items?.data?.[0];
        const end = item?.current_period_end || s.current_period_end;
        plan.next_payment = !s.cancel_at_period_end && end ? new Date(end * 1000).toISOString().slice(0, 10) : null;
        plan.ends_on = s.cancel_at_period_end && end ? new Date(end * 1000).toISOString().slice(0, 10) : null;
        plan.amount = item?.price?.unit_amount ?? null;
        plan.currency = s.currency || item?.price?.currency || "eur";
        plan.manage = true;
        // a downgrade waiting for the month end: its plan and date
        if (s.schedule) {
          const sc = await stripe.subscriptionSchedules.retrieve(typeof s.schedule === "string" ? s.schedule : s.schedule.id);
          const next = (sc.phases || []).find((ph) => ph.start_date > Date.now() / 1000);
          const pid = next?.items?.[0]?.price;
          if (next && pid) {
            const { data: p } = await train().from("stripe_prices").select("tier")
              .eq("price_id", typeof pid === "string" ? pid : pid.id).maybeSingle();
            if (p?.tier) plan.pending = { tier: p.tier, name: TIER[p.tier] || "", on: new Date(next.start_date * 1000).toISOString().slice(0, 10) };
            // the next payment is the lower price
            const np = typeof pid === "string" ? await stripe.prices.retrieve(pid) : pid;
            if (np?.unit_amount != null) plan.amount = np.unit_amount;
          }
        }
      } catch (x) { plan.manage = false; }
      // nothing is charged while it is paused: the "Paused" line says when
      if (plan.paused_until) plan.next_payment = null;
    }
    plans.push(plan);
  }

  // blocks waiting for their start date are not enrolments yet
  const { data: waiting } = await train().from("purchases")
    .select("weeks, status, purchased_at, tpl:tracks!purchases_template_id_fkey(name, brand)")
    .eq("athlete_id", a.id).eq("status", "awaiting_start");
  for (const p of waiting || []) {
    blocks.push({ name: p.tpl?.name || "Block", programme: p.tpl?.name || null,
      brand: String(p.tpl?.brand || "tgc").toLowerCase(), coach: null,
      started: null, ends: null, status: "awaiting_start", weeks: p.weeks });
  }
  return { plans, blocks };
}

// every Stripe customer with this email: the list is exact about case, so
// Stripe's search (which is not) is asked as well
async function customersOf(email) {
  const seen = new Map();
  for await (const c of stripe.customers.list({ email, limit: 100 })) seen.set(c.id, c);
  try {
    const found = await stripe.customers.search({ query: `email:'${email.replace(/'/g, "\\'")}'`, limit: 100 });
    for (const c of found.data || []) seen.set(c.id, c);
  } catch (x) {}
  return [...seen.values()];
}

// A payment's items, VAT and invoice number, whichever way it was taken:
// a Stripe invoice (programming, monthly payments, most seminars), a
// checkout without one (one-off payments), or a bare payment (a block's
// 4-weekly payment, whose VAT the app recorded).
async function detailsOf(ch) {
  let unsure = false;
  const inv = ch.invoice && typeof ch.invoice === "object" ? ch.invoice : null;
  const lines = [];
  if (inv) {
    for (const l of inv.lines?.data || []) {
      const taxes = l.tax_amounts || l.taxes || [];
      const tax = taxes.reduce((n, t) => n + (t.amount || 0), 0);
      const inclusive = taxes.some((t) => t.inclusive || t.tax_behavior === "inclusive");
      const after = l.amount - (l.discount_amounts || []).reduce((n, d) => n + (d.amount || 0), 0);
      lines.push({ what: l.description || "Item", net: inclusive ? after - tax : after, tax });
    }
  } else {
    const pi = typeof ch.payment_intent === "string" ? ch.payment_intent : ch.payment_intent?.id;
    if (pi) {
      // If Stripe does not answer, the items and VAT are not known: the
      // invoice PDF is refused rather than made wrong (step 4C, 30 Nov 2026).
      const ss = await stripe.checkout.sessions.list({ payment_intent: pi, limit: 1, expand: ["data.line_items"] })
        .catch((e) => { console.error("invoice items", pi, e.message); unsure = true; return null; });
      for (const l of ss?.data?.[0]?.line_items?.data || []) {
        const qty = l.quantity && l.quantity > 1 ? ` × ${l.quantity}` : "";
        lines.push({ what: (l.description || "Item") + qty, net: l.amount_total - (l.amount_tax || 0), tax: l.amount_tax || 0 });
      }
      if (!lines.length) {
        const { data: p } = await db.schema("train").from("payments").select("tax_cents")
          .eq("stripe_invoice_id", pi).maybeSingle();
        const tax = p?.tax_cents || 0;
        lines.push({ what: ch.description || "Payment", net: ch.amount - tax, tax });
      }
    }
  }
  if (!lines.length) lines.push({ what: ch.description || "Payment", net: ch.amount, tax: 0 });
  return {
    what: inv?.description || lines[0].what.replace(/ × \d+$/, "") || ch.description || "Payment",
    lines,
    number: inv?.number || ch.receipt_number || ch.id.slice(-10).toUpperCase(),
    pdf: inv?.invoice_pdf || null,
    unsure,
  };
}

async function chargesOf(email) {
  const out = [];
  for (const c of await customersOf(email)) {
    const charges = await stripe.charges.list({ customer: c.id, limit: 100, expand: ["data.invoice"] });
    for (const ch of charges.data || []) if (ch.status === "succeeded" && ch.paid) out.push(ch);
  }
  return out;
}

async function receipts(email) {
  const out = [];
  for (const ch of await chargesOf(email)) {
    const d = await detailsOf(ch);
    out.push({
      id: ch.id,
      date: new Date(ch.created * 1000).toISOString(),
      what: d.what,
      amount: ch.amount,
      refunded: ch.amount_refunded || 0,
      currency: ch.currency,
      number: d.number,
      receipt: ch.receipt_url || null,
    });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

// ---------- the BirdBox invoice (Nathan, 1 Nov 2026) ----------
//
// For a payment already made: BirdBox's name, address and VAT number, the
// buyer, each item with its VAT, and "paid". Made the same each time from
// Stripe, so nothing is stored. A business can add its own name and VAT
// number; the VAT shown is what was charged and cannot change afterwards.

// the BirdBox logo for light pages, from the website itself; an invoice
// still downloads without it if it cannot be fetched
const LOGO_URL = (process.env.URL || "https://www.birdboxcoaching.com") + "/brand/birdBox.png";
let logoBytes = null;
async function logo() {
  if (!logoBytes) {
    const r = await fetch(LOGO_URL).catch(() => null);
    if (r && r.ok) logoBytes = new Uint8Array(await r.arrayBuffer());
  }
  return logoBytes;
}

const BIRDBOX = ["BirdBox Coaching Limited", "19 Baggot Street Lower", "Dublin 2, D02 X658", "Ireland", "VAT IE4429982WH"];

// the built-in fonts cover Western European letters; others lose accents
// or become "?" so the page still opens
const WIN = new Set([..."€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"]);
const LOOKS = { "Ł": "L", "ł": "l", "Đ": "D", "đ": "d", "Ħ": "H", "ħ": "h", "ı": "i", "ŀ": "l", "Ŀ": "L" };
const plain = (t) => [...String(t ?? "")].map((ch) => {
  const c = ch.codePointAt(0);
  if (LOOKS[ch]) return LOOKS[ch];
  if ((c >= 32 && c < 127) || (c >= 160 && c < 256) || WIN.has(ch)) return ch;
  const base = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return /^[\x20-\x7e]+$/.test(base) ? base : c === 10 ? " " : "?";
}).join("");

async function invoice(email, body) {
  const id = String(body.charge || "");
  if (!/^(ch|py)_\w+$/.test(id)) return json({ error: "That payment could not be found." }, 404);
  const mine = (await chargesOf(email)).find((c) => c.id === id);
  if (!mine) return json({ error: "That payment could not be found." }, 404);
  const company = plain(String(body.company || "").replace(/\s+/g, " ").trim().slice(0, 100));
  const vat = plain(String(body.vat || "").replace(/\s+/g, "").toUpperCase().slice(0, 20));

  const d = await detailsOf(mine);
  if (d.unsure) return json({ error: "We could not build this invoice just now. Try again in a minute, or write to info@birdboxcoaching.com." }, 502);
  const cur = (mine.currency || "eur").toUpperCase();
  // a space after the symbol: in Helvetica the euro sign touches the figure
  const money = (c) => new Intl.NumberFormat("en-IE", { style: "currency", currency: cur }).format((c || 0) / 100)
    .replace(/^([^\d-]+)/, "$1 ").replace(/\s+/g, " ");
  const country = (code) => { try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code); } catch (x) { return code; } };
  const day = (t) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

  const b = mine.billing_details || {};
  const cust = mine.customer && typeof mine.customer === "object" ? mine.customer : null;
  const a = b.address || cust?.address || {};
  const to = [company || null, b.name || cust?.name || null, vat ? "VAT " + vat : null,
    a.line1, a.line2, [a.postal_code, a.city].filter(Boolean).join(" "), a.state, a.country ? country(a.country) : null,
    b.email || email].filter(Boolean).map(plain);

  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const f = await doc.embedFont(StandardFonts.Helvetica);
  const fb = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.08, 0.07);
  const text = (t, x, y, size = 10, bold = false) => page.drawText(plain(t), { x, y, size, font: bold ? fb : f, color: ink });
  const right = (t, x, y, size = 10, bold = false) => {
    const w = (bold ? fb : f).widthOfTextAtSize(plain(t), size);
    text(t, x - w, y, size, bold);
  };
  const rule = (y) => page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 0.6, color: ink });
  const fit = (t, max, size) => { let s2 = plain(t); while (s2.length > 3 && f.widthOfTextAtSize(s2, size) > max) s2 = s2.slice(0, -2); return s2 === plain(t) ? s2 : s2 + "…"; };

  let y = 790;
  const png = await logo();
  if (png) {
    try {
      const img = await doc.embedPng(png);
      const h = 64, w = h * img.width / img.height;
      page.drawImage(img, { x: 50, y: 754, width: w, height: h });
    } catch (x) {}
  }
  text("INVOICE", png ? 122 : 50, y - 10, 22, true);
  right(d.number, 545, y, 12, true);
  right("Date " + day(mine.created), 545, y - 16, 9);

  y = 725;
  text("From", 50, y, 9, true);
  text("To", 320, y, 9, true);
  BIRDBOX.forEach((l, i) => text(l, 50, y - 14 - i * 13));
  to.forEach((l, i) => text(fit(l, 225, 10), 320, y - 14 - i * 13));
  y = y - 14 - Math.max(BIRDBOX.length, to.length) * 13 - 24;

  text("Description", 50, y, 9, true);
  right("Before VAT", 395, y, 9, true);
  right("VAT", 470, y, 9, true);
  right("Total", 545, y, 9, true);
  y -= 6; rule(y); y -= 16;
  let net = 0, tax = 0;
  for (const l of d.lines) {
    const rate = l.net ? Math.round((l.tax / l.net) * 1000) / 10 : 0;
    text(fit(l.what, 245, 10), 50, y);
    right(money(l.net), 395, y);
    right(l.tax ? money(l.tax) + " (" + rate + "%)" : "0", 470, y);
    right(money(l.net + l.tax), 545, y);
    net += l.net; tax += l.tax; y -= 16;
  }
  y -= 2; rule(y); y -= 18;
  text("Total before VAT", 320, y); right(money(net), 545, y); y -= 15;
  text("VAT", 320, y); right(money(tax), 545, y); y -= 17;
  text("Total", 320, y, 12, true); right(money(net + tax), 545, y, 12, true); y -= 22;
  text(`Paid in full by card on ${day(mine.created)}. Thank you.`, 50, y, 10, true); y -= 14;
  if (mine.amount_refunded) { text(`${money(mine.amount_refunded)} has since been refunded.`, 50, y, 10); y -= 14; }
  if (!tax) { text("No VAT was charged on this payment.", 50, y, 9); y -= 14; }

  text("BirdBox Coaching Limited · 19 Baggot Street Lower, Dublin 2, D02 X658, Ireland · VAT IE4429982WH", 50, 60, 8);
  text("Questions about this invoice: info@birdboxcoaching.com", 50, 48, 8);

  const bytes = await doc.save();
  return json({ pdf: Buffer.from(bytes).toString("base64"), filename: `BirdBox invoice ${d.number}.pdf` });
}

// ---------- the Level 1 discounts (Nathan, 1 Nov 2026) ----------

// online -> live: a one-day pass for their own booking, in their name
async function seminarPass(user, email, brand) {
  if (!BRANDS.includes(brand)) return json({ error: "That discount could not be found." }, 404);
  const mine = (await discountsFor(user, email)).find((d) => d.kind === "seminar" && d.brand === brand);
  if (!mine || await passUsed(email, brand)) return json({ error: "That discount could not be found." }, 404);
  const name = await lockedName(user, email);
  if (!name || !name.first || !name.last) {
    return json({ error: "We need your full name on record first. Write to info@birdboxcoaching.com and we will set it up." }, 409);
  }
  const pass = makePass({ user: user.id, email, first: name.first, last: name.last, brand });
  return json({ pass, url: `/${brand}/level-1/#map` });
}

// live -> online: their personal offer link, made now if the seminar's
// follow-up never made one (as the portal's "Send 50% link" does)
async function onlineOffer(user, email, brand) {
  if (!BRANDS.includes(brand)) return json({ error: "That discount could not be found." }, 404);
  const mine = (await discountsFor(user, email)).find((d) => d.kind === "online" && d.brand === brand);
  if (!mine) return json({ error: "That discount could not be found." }, 404);
  // from a seminar booked with us, or a SimpleCert certificate from the
  // last five years (Nathan, 17 Nov 2026)
  const col = mine.registration_id ? "registration_id" : "past_certificate_id";
  const key = mine.registration_id || mine.past_certificate_id;
  let { data: offer } = await db.from("online_offers").select("id, token, redeemed_at")
    .eq(col, key).maybeSingle();
  if (offer?.redeemed_at) return json({ error: "You have already used this discount." }, 409);
  if (!offer) {
    let courseId = null;
    if (mine.registration_id) {
      const { data: reg } = await db.from("registrations").select("course_id").eq("id", mine.registration_id).maybeSingle();
      courseId = reg?.course_id || null;
    }
    await db.from("online_offers").upsert({
      token: randomBytes(18).toString("base64url"), [col]: key,
      course_id: courseId, brand, level: "1", discount_percent: PASS_PERCENT,
    }, { onConflict: col, ignoreDuplicates: true });
    ({ data: offer } = await db.from("online_offers").select("id, token, redeemed_at")
      .eq(col, key).maybeSingle());
  }
  if (!offer?.token) return json({ error: "Your link could not be made. Write to info@birdboxcoaching.com." }, 500);
  return json({ url: `/offer/?t=${offer.token}` });
}

// ---- CoachRx athletes moving over (Nathan, 1 Nov 2026) ----
//
// Their offer is in train.move_offers, made from Barney's sheet, matched by
// the email they sign in with:
//   Tier 1 at their price (€35, or a promised €19.98), and with the
//   standard offer Tier 2 for the same €35. Someone paying CoachRx now is
//   not charged until their next CoachRx date (free_until); someone who is
//   not pays from today, or takes the free trial instead and loses the
//   offer. Their price lasts while they keep paying.
//   For 40 days after moving: Tier 2 for €35, and Tier 3 at €120 less the
//   gap between €35 and their price (€104.98 on €19.98). Not on "t1_only".
// Changed 6 Nov 2026 (Nathan): the standard offer is Tier 2 for €35 with no
// choice of tier; "free" is a free Tier 1 account with no card (staff and
// free CoachRx accounts); and an offer not taken by MOVE_DEADLINE has gone,
// so their link shows the normal prices. Moved before it, they keep it.
const MOVE_T2 = 3500, NORMAL_T3 = 12000, T1_STANDARD = 3500;
export const MOVE_DEADLINE = "2026-11-22";
// one person can be given a later date in move_offers.open_until (Azad
// Faudzi wrote on 23 Nov, the day after it closed: Nathan honoured it)
const moveDeadline = (o) => (o?.open_until && o.open_until > MOVE_DEADLINE ? o.open_until : MOVE_DEADLINE);
const moveOpen = (o) => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Dublin" }) <= moveDeadline(o);
// Ireland included: programming is taxed for Irish buyers too (Kristine, 4 Nov 2026)
const EU_VAT = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU",
  "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"];
const vatApplies = (c) => c === "GB" || EU_VAT.includes(c);

async function moveOffer(email) {
  const { data } = await train().from("move_offers").select("*").eq("email", email).maybeSingle();
  return data || null;
}
const upgradesAllowed = (o) => o.offer !== "t1_only";
const t3Price = (o) => NORMAL_T3 - Math.max(0, T1_STANDARD - o.price_cents);
const moveTierPrice = (o, tier) => tier === 1 ? o.price_cents : tier === 2 ? MOVE_T2 : t3Price(o);

async function moveOfferView(email) {
  const o = await moveOffer(email);
  // declined, or gave the offer up for the free trial
  if (!o || o.status === "declined" || o.status === "trial") return null;
  const today = new Date().toISOString().slice(0, 10);
  const window = o.status === "moved" && o.upgrade_until && o.upgrade_until >= today && upgradesAllowed(o);
  if (o.status === "moved" && !window) return null;
  if (o.status !== "moved" && !moveOpen(o)) return null;
  const upgrades = window ? [
    ...(o.moved_tier < 2 ? [{ tier: 2, cents: MOVE_T2 }] : []),
    // only when it is below the normal €120
    ...(o.moved_tier < 3 && t3Price(o) < 12000 ? [{ tier: 3, cents: t3Price(o) }] : []),
  ] : [];
  // moved, with no reduced upgrade left to offer: their plan card shows
  // instead of the offer (Nathan's test, 7 Nov 2026)
  if (o.status === "moved" && !upgrades.length) return null;
  return {
    status: o.status, offer: o.offer, first_name: o.first_name, deadline: moveDeadline(o),
    free: o.offer === "free",
    // the standard offer is Tier 2 only; the others Tier 1 at their price
    tier1_cents: o.offer === "t2_offer" || o.offer === "free" ? null : o.price_cents,
    tier2_cents: o.offer === "t2_offer" ? MOVE_T2 : null,
    free_until: o.free_until && o.free_until > today ? o.free_until : null,
    // the trial is only for people not paying CoachRx now, and never instead of a free account
    can_trial: (o.status === "ready" || o.status === "emailed") && o.offer !== "free" ? !o.free_until : false,
    upgrade_until: window ? o.upgrade_until : null,
    upgrades,
  };
}

async function tierProduct(tier) {
  const { data: p } = await train().from("stripe_prices").select("price_id")
    .eq("tier", tier).eq("active", true).like("price_id", "price_%").limit(1).maybeSingle();
  if (!p?.price_id) return null;
  const price = await stripe.prices.retrieve(p.price_id);
  return typeof price.product === "string" ? price.product : price.product.id;
}

async function moveStart(email, tier, context) {
  const o = await moveOffer(email);
  if (!o || !["ready", "emailed"].includes(o.status)) return json({ error: "That offer could not be found. Write to info@birdboxcoaching.com and we'll sort it." }, 404);
  if (!moveOpen(o)) return json({ error: "Your transfer offer ended on 22 November. The plans below are open to you at the normal prices." }, 400);
  if (o.offer === "free" || tier !== (o.offer === "t2_offer" ? 2 : 1)) return json({ error: "That offer is not available." }, 400);
  const product = await tierProduct(tier);
  if (!product) return json({ error: "That plan is not on sale yet." }, 400);
  const country = String(context?.geo?.country?.code || "").toUpperCase();
  // Stripe needs a free period to end at least two days ahead: someone
  // paid up to tomorrow gets the two days, rather than paying twice
  const paidTo = o.free_until ? Math.floor(new Date(o.free_until + "T12:00:00Z").getTime() / 1000) : 0;
  const free = paidTo > Date.now() / 1000;
  const ends = Math.max(paidTo, Math.ceil(Date.now() / 1000) + 2 * 86400 + 3600);
  const meta = { app: "birdbox-train", kind: "programming", tier: String(tier), move_offer: o.id, country };
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer_email: email,
    payment_method_types: ["card"],
    billing_address_collection: "required",
    automatic_tax: { enabled: vatApplies(country) },
    line_items: [{ quantity: 1, price_data: { currency: "eur", product, unit_amount: moveTierPrice(o, tier),
      tax_behavior: "inclusive", recurring: { interval: "month" } } }],
    subscription_data: { metadata: meta, ...(free ? { trial_end: ends } : {}) },
    metadata: meta,
    custom_text: free ? { submit: { message: "Nothing is charged until " + new Date(ends * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long" }) + ", the end of what you paid CoachRx for." } } : undefined,
    success_url: site("/learn/?moved=1#programming"),
    cancel_url: site("/learn/#programming"),
  });
  return json({ url: session.url });
}

// A past member's offer (Nathan, 7 Nov 2026), in train.comeback_offers,
// matched by the email they sign in with: Gymnastics + Community (Tier 2)
// for the Tier 1 price, €35 a month, for as long as they keep it (cancel
// and come back, and it is the normal price). The first 7 days are free:
// card now, the first €35 on day 8. Open until offer_until, 30 days from
// the email; after that it is gone and they see the normal prices. Not
// shown to anyone already on a paid programming plan.
//
// Anyone on the two-week free trial can now see it during the trial (a
// trial is not a plan). A row with source "trial offer" is the same offer
// made to a trialist (Nathan, 19 Nov 2026, Susanna Teran): no "welcome
// back", and instead of 7 more free days the first €35 is taken the day
// after their trial ends. Past members keep their 7 free days.
const TRIAL_OFFER = "trial offer";
// Free time that starts when they join (Nathan, 22 Dec 2026: Barney's trial
// follow-ups, Fellipe and Susanna): a row with source "free until" and a
// first_charge_on. They have no free place of their own yet: joining gives
// them the programming now, with the card taken and nothing charged until
// first_charge_on. Ernesto's kind (free months already running) is unchanged.
const FREE_UNTIL = "free until";
const COMEBACK_CENTS = 3500, COMEBACK_FREE_DAYS = 7;
// A person can have more than one offer over time (the Offers page, 22 Dec
// 2026): the open one if there is one, otherwise the newest.
async function comebackOffer(email) {
  const { data } = await train().from("comeback_offers").select("*").eq("email", email)
    .order("created_at", { ascending: false }).limit(10);
  return (data || []).find((o) => o.status === "ready" || o.status === "emailed") || data?.[0] || null;
}

// ---- offers from the Offers page (Nathan, 22 Dec 2026) ----
// Barney (manager), Nathan and Michaela (admins) make them in the app's
// Offers page (the app's netlify/functions/offers.mjs). A row with
// base_cents is one of these: any plan from Tier 2 up (a coached plan is an
// upgrade), % off the first month and/or every month, and free time: free
// until first_charge_on, or free_days from joining. The sums are the same
// as the app's netlify/shared/offer-mail.mjs, so the email and this card agree.
const pctOff = (cents, pct) => Math.round(cents * (100 - (Number(pct) || 0)) / 100);
function offerAmounts(o) {
  const monthly = pctOff(o.base_cents, o.ongoing_pct);
  const first = Number(o.first_pct) > Number(o.ongoing_pct) ? pctOff(o.base_cents, o.first_pct) : monthly;
  return { monthly, first };
}
// the highest plan they pay for (or were given with a card), 0 if none
async function payingTier(user, email) {
  const a = await athleteOf(user, email);
  if (!a) return 0;
  const { data } = await train().from("enrolments").select("tier, is_free, stripe_subscription_id")
    .eq("athlete_id", a.id).in("status", ["consulting", "active", "past_due", "paused"]).lte("tier", 5)
    .not("is_trial", "is", true);
  return Math.max(0, ...(data || []).filter((e) => !e.is_free || e.stripe_subscription_id).map((e) => e.tier));
}
// can they take it: the blog plan only if they pay for nothing; a coached
// plan only above what they have
async function offerBlocked(user, email, o) {
  const t = await payingTier(user, email);
  return Number(o.tier) >= 3 ? t >= Number(o.tier) : t > 0;
}
// when the first payment is taken (seconds), or null for straight away
function offerFirstAt(o) {
  if (o.first_charge_on) return firstChargeOn(o);
  if (Number(o.free_days) > 0) return Math.floor(Date.now() / 1000) + Number(o.free_days) * 86400;
  return null;
}
function offerView(o) {
  const { monthly, first } = offerAmounts(o);
  const at = offerFirstAt(o);
  return { custom: true, tier: o.tier, plan: TIER[o.tier] || TIER[2], upgrade: Number(o.tier) >= 3, first_name: o.first_name,
    deadline: o.offer_until, base_cents: o.base_cents, monthly_cents: monthly,
    first_cents: !at && first !== monthly ? first : null, first_pct: o.first_pct, ongoing_pct: o.ongoing_pct,
    free_days: o.first_charge_on ? 0 : Number(o.free_days) || 0,
    free_until: at ? new Date((at - 86400) * 1000).toISOString().slice(0, 10) : null,
    first_charge: at ? new Date(at * 1000).toISOString().slice(0, 10) : null };
}
async function offerStart(user, email, o, context) {
  if (await offerBlocked(user, email, o)) return json({ error: Number(o.tier) >= 3 ? "You are already on this plan or a higher one." : "You are already on a programming plan." }, 400);
  const product = await tierProduct(Number(o.tier));
  if (!product) return json({ error: "That plan is not on sale yet. Write to info@birdboxcoaching.com and we'll sort it." }, 400);
  const country = String(context?.geo?.country?.code || "").toUpperCase();
  const meta = { app: "birdbox-train", kind: "programming", tier: String(o.tier), comeback_offer: o.id, country };
  const { monthly, first } = offerAmounts(o);
  const at = offerFirstAt(o);
  const day = (t) => new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  // a lower first month, when they pay from joining: a one-off discount on it
  let discounts;
  if (!at && first < monthly) {
    const c = await stripe.coupons.create({ amount_off: monthly - first, currency: "eur", duration: "once",
      max_redemptions: 1, name: `First month ${o.first_pct}% off` });
    discounts = [{ coupon: c.id }];
  }
  const note = at ? `Nothing is taken until ${day(at)}; cancel before then in BirdBox Learn and you pay nothing.`
    : discounts ? `Your first month is €${(first / 100).toFixed(2)}, then €${(monthly / 100).toFixed(2)} a month.`
    : `€${(monthly / 100).toFixed(2)} a month, starting today.`;
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer_email: email,
    payment_method_types: ["card"],
    billing_address_collection: "required",
    automatic_tax: { enabled: vatApplies(country) },
    line_items: [{ quantity: 1, price_data: { currency: "eur", product, unit_amount: monthly,
      tax_behavior: "inclusive", recurring: { interval: "month" } } }],
    ...(discounts ? { discounts } : {}),
    subscription_data: { metadata: meta, ...(at ? { trial_end: at } : {}) },
    metadata: meta,
    custom_text: { submit: { message: note } },
    success_url: site("/learn/?moved=1#programming"),
    cancel_url: site("/learn/#programming"),
  });
  return json({ url: session.url });
}
// A group link (?offer=<code>): the first time someone signed in opens it,
// the link's deal becomes their own offer, open until the link closes.
// Someone who already has an open offer keeps theirs; each person once per link.
async function claimLink(user, email, code) {
  code = String(code || "").trim().toLowerCase();
  if (!/^[a-z0-9-]{3,40}$/.test(code)) return;
  const { data: l } = await train().from("offer_links").select("*").eq("code", code).maybeSingle();
  if (!l || !l.active || l.open_until < dublinToday()) return;
  const cur = await comebackOffer(email);
  if (cur && (cur.status === "ready" || cur.status === "emailed") && cur.offer_until >= dublinToday()) return;
  const { count: mine } = await train().from("comeback_offers").select("id", { count: "exact", head: true }).eq("link_id", l.id).eq("email", email);
  if (mine) return;
  if (l.max_uses) {
    const { count } = await train().from("comeback_offers").select("id", { count: "exact", head: true }).eq("link_id", l.id);
    if ((count || 0) >= l.max_uses) return;
  }
  if (await offerBlocked(user, email, l)) return;
  // an old offer that ran out makes way
  if (cur && (cur.status === "ready" || cur.status === "emailed"))
    await train().from("comeback_offers").update({ status: "withdrawn", withdrawn_at: new Date().toISOString() }).eq("id", cur.id);
  const a = await athleteOf(user, email);
  const { data: who } = a ? await train().from("athletes").select("first_name, last_name").eq("id", a.id).maybeSingle() : { data: null };
  await train().from("comeback_offers").insert({ email, first_name: who?.first_name || null, last_name: who?.last_name || null,
    source: "link: " + l.label, status: "emailed", emailed_at: new Date().toISOString(), offer_until: l.open_until,
    athlete_id: a?.id || null, tier: l.tier, base_cents: l.base_cents, first_pct: l.first_pct, ongoing_pct: l.ongoing_pct,
    free_days: l.free_days || 0, link_id: l.id });
}
const dublinToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Dublin" });
// a paid (or given) plan: the free trial does not count
async function onPlan(user, email, ignoreFree = false) {
  const a = await athleteOf(user, email);
  if (!a) return false;
  let q = train().from("enrolments").select("id", { count: "exact", head: true })
    .eq("athlete_id", a.id).in("status", ["consulting", "active", "past_due", "paused"]).lte("tier", 5)
    .not("is_trial", "is", true);
  // someone on free months we gave them (no card) is not on a paid plan
  if (ignoreFree) q = q.or("is_free.not.is.true,stripe_subscription_id.not.is.null");
  const { count } = await q;
  return (count || 0) > 0;
}
// An offer made to someone on free months (Nathan, 7 Dec 2026: Ernesto
// Garza, two months free from Barney): comeback_offers.first_charge_on is
// the day their free months end, and the first €35 is taken that day. They
// add their card now and carry on with no gap. Stripe needs the date at
// least two days ahead; after that the offer charges from today.
// Tier 2's usual euro price, as on sale now (it was written in as €60, and
// stayed so after Tier 2 went to €50 on 1 Dec 2026)
async function tier2Normal() {
  const { data } = await train().from("stripe_prices").select("gross_cents, amounts")
    .eq("tier", 2).eq("active", true).not("gross_cents", "is", null).order("gross_cents", { ascending: false }).limit(1);
  const r = data?.[0];
  return Number(r?.amounts?.eur) || Number(r?.gross_cents) || 5000;
}
const firstChargeOn = (o) => {
  if (!o?.first_charge_on) return null;
  const t = Math.floor(new Date(o.first_charge_on + "T12:00:00Z").getTime() / 1000);
  return t > Math.ceil(Date.now() / 1000) + 2 * 86400 + 3600 ? t : null;
};
// the last day of their free trial (on now or ended), "YYYY-MM-DD", or null
async function trialLastDay(user, email) {
  const a = await athleteOf(user, email);
  if (!a) return null;
  const { data } = await train().from("enrolments").select("end_date")
    .eq("athlete_id", a.id).eq("is_trial", true).not("end_date", "is", null)
    .order("end_date", { ascending: false }).limit(1);
  return data?.[0]?.end_date || null;
}
// when the first €35 is taken: the day after the trial (Stripe needs it at
// least two days ahead, so a trial ending tomorrow or already over is
// charged now: no extra free days), or day 8 for a past member
function comebackFirstCharge(trialOffer, lastDay) {
  if (trialOffer) {
    if (!lastDay) return null;
    const t = Math.floor(new Date(lastDay + "T12:00:00Z").getTime() / 1000) + 86400;
    return t > Math.ceil(Date.now() / 1000) + 2 * 86400 + 3600 ? t : null;
  }
  return Math.floor(Date.now() / 1000) + COMEBACK_FREE_DAYS * 86400;
}
// A 1:1 place a coach has accepted after the call (Nathan, 20 Nov 2026):
// the Accept email sends them here, they make their login, and start from
// their own account. The payment link is the application's own (7 days,
// their email only); the checkout comes back to Learn when they have paid.
const PAY_URL = "https://app.birdboxcoaching.com/.netlify/functions/checkout?pay=";
// the start day's day of the month, next time it comes round at least 2
// days ahead (noon Dublin), as the programming checkout's nextSameDay
function nextSameDay(start, now = Date.now()) {
  const want = Number(String(start).slice(8, 10));
  const d = new Date(now);
  for (let i = 0; i < 3; i++) {
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + i;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const t = Date.UTC(y, m, Math.min(want, last), 12);
    if (t > now + 2 * 86400000) return new Date(t).toISOString().slice(0, 10);
  }
  return null;
}
async function oneToOneView(email) {
  if (!email) return null;
  const { data } = await train().from("applications")
    .select("tier, brand, first_name, coach_id, pay_code, pay_expires_at, status, accepted_at, paid_at, offer")
    .ilike("email", email.replace(/[%_\\]/g, "\\$&")).in("status", ["accepted", "paid"])
    .order("accepted_at", { ascending: false }).limit(1);
  const a = data?.[0];
  // paid in the last 36 hours: the "You are in" note stays on Programming
  // that long, then goes (Nathan, 20 Nov 2026)
  // A place on its own terms (Nathan, 27 Nov 2026: Anna-Lena): its own
  // monthly price, a set-up fee paid at the start, and the day the programme
  // and the monthly payments begin. Set on the application by hand.
  const o = a?.offer;
  const own = o && Number.isInteger(Number(o.monthly_cents)) && Number(o.monthly_cents) >= 100 ? {
    monthly_cents: Number(o.monthly_cents),
    setup_cents: Number(o.setup_cents) > 0 ? Number(o.setup_cents) : 0,
    start_on: /^\d{4}-\d{2}-\d{2}$/.test(o.start_on || "")
      && new Date(o.start_on + "T12:00:00Z") > new Date(Date.now() + 2 * 86400000) ? o.start_on : null,
    currency: String(o.currency || "eur").toLowerCase(),
    // a client their coach already programs, moving to a monthly payment
    // (Nathan, 17 Dec 2026: Emily): too late for the agreed first payment,
    // this month is paid now and the monthly day stays the same (as the
    // checkout does it)
    existing: o.existing === true,
    first_now: o.existing === true && /^\d{4}-\d{2}-\d{2}$/.test(o.start_on || "")
      && !(new Date(o.start_on + "T12:00:00Z") > new Date(Date.now() + 2 * 86400000)),
    next_on: o.existing === true && /^\d{4}-\d{2}-\d{2}$/.test(o.start_on || "") ? nextSameDay(o.start_on) : null
  } : null;
  const existing = o?.existing === true;
  if (a?.status === "paid" && a.paid_at && Date.now() - new Date(a.paid_at).getTime() < 36 * 3600 * 1000) {
    return { paid: true, started_at: a.paid_at, brand: a.brand || "tgc", existing,
      starts_on: !existing && o && /^\d{4}-\d{2}-\d{2}$/.test(o.start_on || "") && o.start_on > new Date().toISOString().slice(0, 10) ? o.start_on : null };
  }
  if (!a || a.status !== "accepted" || !a.pay_code) return null;
  // not open yet (Nathan, 17 Dec 2026): nothing shows before its time
  if (o?.open_at && Date.parse(o.open_at) > Date.now()) return null;
  const { data: coach } = a.coach_id
    ? await db.from("staff").select("full_name").eq("id", a.coach_id).maybeSingle() : { data: null };
  const expired = !a.pay_expires_at || new Date(a.pay_expires_at) < new Date();
  return { tier: a.tier, brand: a.brand || "tgc", name: TIER[a.tier] || "One-to-one coaching",
    first_name: a.first_name || null, coach: coach?.full_name || null,
    until: a.pay_expires_at, expired, url: expired ? null : PAY_URL + encodeURIComponent(a.pay_code), own };
}
async function comebackView(user, email) {
  const o = await comebackOffer(email);
  if (!o || o.status !== "emailed" || !o.offer_until || o.offer_until < dublinToday()) return null;
  if (o.base_cents) {
    const t = await payingTier(user, email);
    if (Number(o.tier) >= 3 ? t >= Number(o.tier) : t > 0) return null;
    // a coached plan ends the blog plan they pay for now (the app's webhook)
    return { ...offerView(o), replaces: t > 0 };
  }
  if (await onPlan(user, email, !!o.first_charge_on)) return null;
  if (o.first_charge_on) {
    const first = firstChargeOn(o);
    return { free_months: true, free_start: o.source === FREE_UNTIL, trial: false, first_name: o.first_name, deadline: o.offer_until, cents: COMEBACK_CENTS, normal_cents: await tier2Normal(),
      free_until: new Date(new Date(o.first_charge_on + "T12:00:00Z").getTime() - 86400000).toISOString().slice(0, 10), first_charge: first ? new Date(first * 1000).toISOString().slice(0, 10) : null };
  }
  const trial = o.source === TRIAL_OFFER;
  const trial_end = trial ? await trialLastDay(user, email) : null;
  const first = trial ? comebackFirstCharge(true, trial_end) : null;
  return { trial, first_name: o.first_name, deadline: o.offer_until, cents: COMEBACK_CENTS, normal_cents: await tier2Normal(), free_days: COMEBACK_FREE_DAYS,
    trial_end, first_charge: first ? new Date(first * 1000).toISOString().slice(0, 10) : null };
}
async function comebackStart(user, email, context) {
  const o = await comebackOffer(email);
  if (!o || o.status !== "emailed" || !o.offer_until) return json({ error: "That offer could not be found. Write to info@birdboxcoaching.com and we'll sort it." }, 404);
  if (o.offer_until < dublinToday()) return json({ error: "Your offer ended on " + new Date(o.offer_until + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long" }) + ". The plans below are open to you at the normal prices." }, 400);
  if (o.base_cents) return offerStart(user, email, o, context);
  if (await onPlan(user, email, !!o.first_charge_on)) return json({ error: "You are already on a programming plan." }, 400);
  const product = await tierProduct(2);
  if (!product) return json({ error: "That plan is not on sale yet." }, 400);
  const country = String(context?.geo?.country?.code || "").toUpperCase();
  const meta = { app: "birdbox-train", kind: "programming", tier: "2", comeback_offer: o.id, country };
  const months = !!o.first_charge_on;
  const trial = !months && o.source === TRIAL_OFFER;
  const lastDay = trial ? await trialLastDay(user, email) : null;
  const firstAt = months ? firstChargeOn(o) : comebackFirstCharge(trial, lastDay);
  const first = firstAt ? new Date(firstAt * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long" }) : null;
  const note = months && o.source === FREE_UNTIL ? (first ? "Your programming starts today, free. Nothing is taken until " + first + "; cancel before then in BirdBox Learn and you pay nothing."
      : "Your free time is over, so your first month starts today.")
    : months ? (first ? "Your free months carry on. Nothing is taken until " + first + "; cancel before then in BirdBox Learn and you pay nothing."
      : "Your free months are ending, so your first month starts today.")
    : !trial ? "Your first 7 days are free. Nothing is taken until " + first + "; cancel before then in BirdBox Learn and you pay nothing."
    : first ? "Your free trial carries on. Nothing is taken until " + first + ", the day after it ends; cancel before then in BirdBox Learn and you pay nothing."
    : "Your free trial is ending or has ended, so your first month starts today.";
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer_email: email,
    payment_method_types: ["card"],
    billing_address_collection: "required",
    automatic_tax: { enabled: vatApplies(country) },
    line_items: [{ quantity: 1, price_data: { currency: "eur", product, unit_amount: COMEBACK_CENTS,
      tax_behavior: "inclusive", recurring: { interval: "month" } } }],
    subscription_data: { metadata: meta, ...(firstAt ? { trial_end: firstAt } : {}) },
    metadata: meta,
    custom_text: { submit: { message: note } },
    success_url: site("/learn/?moved=1#programming"),
    cancel_url: site("/learn/#programming"),
  });
  return json({ url: session.url });
}

// they take the free trial instead: the offer is given up (they were told)
async function moveTrial(email) {
  const o = await moveOffer(email);
  if (!o || !["ready", "emailed"].includes(o.status) || o.free_until) return json({ error: "That offer could not be found." }, 404);
  await train().from("move_offers").update({ status: "trial" }).eq("id", o.id);
  return json({ ok: true });
}

// a free account (staff and free CoachRx accounts, Nathan 6 Nov 2026): the
// blog straight away (Tier 2 for our coaches, Tier 1 for others), with no
// card and nothing in Stripe
async function moveFree(user, email) {
  const o = await moveOffer(email);
  if (!o || o.offer !== "free" || !["ready", "emailed"].includes(o.status)) return json({ error: "That offer could not be found. Write to info@birdboxcoaching.com and we'll sort it." }, 404);
  if (!moveOpen(o)) return json({ error: "Your transfer offer ended on 22 November. Write to info@birdboxcoaching.com and we'll sort it." }, 400);
  const { data: p } = await train().from("stripe_prices").select("track_id")
    .eq("tier", 1).eq("active", true).not("track_id", "is", null).limit(1).maybeSingle();
  if (!p?.track_id) return json({ error: "That plan could not be found. Write to info@birdboxcoaching.com." }, 500);
  let a = await athleteOf(user, email);
  if (!a) {
    const { error } = await train().from("athletes").insert({ id: user.id, email, first_name: o.first_name, last_name: o.last_name });
    if (error) throw new Error(error.message);
    a = { id: user.id };
  }
  // our coaches get Tier 2, everyone else Tier 1 (Nathan, 7 Nov 2026): a
  // coach's offer is marked "Coach: …" in its notes
  const tier = /^coach\b/i.test(o.notes || "") ? 2 : 1;
  const { error: e } = await train().rpc("set_programme", { p_athlete: a.id, p_tier: tier, p_track: p.track_id });
  if (e) throw new Error(e.message);
  // marked free, so the coach portal shows "Free" and counts them apart
  // from paying athletes (Nathan, 7 Nov 2026)
  const { error: fe } = await train().from("enrolments").update({ is_free: true })
    .eq("athlete_id", a.id).eq("track_id", p.track_id).in("status", ["active", "consulting"]);
  if (fe) console.error("move_free is_free:", fe.message);
  await train().from("move_offers").update({ status: "moved", athlete_id: a.id, moved_at: new Date().toISOString(),
    moved_tier: tier, upgrade_until: null }).eq("id", o.id);
  return json({ ok: true });
}

// a reduced upgrade within the 40 days: the plan changes now, the
// difference for this month is charged now, and the new price runs on
async function moveUpgrade(user, email, tier) {
  const o = await moveOffer(email);
  const view = await moveOfferView(email);
  const up = view?.upgrades?.find((u) => u.tier === tier);
  if (!o || !up) return json({ error: "That upgrade is not available." }, 400);
  const a = await athleteOf(user, email);
  const { data: e } = await train().from("enrolments").select("stripe_subscription_id")
    .eq("athlete_id", a?.id).in("status", ["active", "past_due"]).not("stripe_subscription_id", "is", null).lte("tier", 3).limit(1).maybeSingle();
  if (!e?.stripe_subscription_id) return json({ error: "Your plan could not be found." }, 404);
  const s = await stripe.subscriptions.retrieve(e.stripe_subscription_id);
  if (s.metadata?.move_offer !== o.id) return json({ error: "That upgrade is not available." }, 400);
  const product = await tierProduct(tier);
  await stripe.subscriptions.update(s.id, {
    items: [{ id: s.items.data[0].id, price_data: { currency: "eur", product, unit_amount: up.cents,
      tax_behavior: "inclusive", recurring: { interval: "month" } } }],
    proration_behavior: s.status === "trialing" ? "none" : "always_invoice",
    metadata: { ...s.metadata, tier: String(tier) },
  });
  await train().from("move_offers").update({ moved_tier: tier }).eq("id", o.id);
  return json({ ok: true });
}

// "Change to this plan" on a blog tier (Nathan, 1 Nov 2026): Stripe's own
// page opens on that change for them to confirm. Moving up is charged the
// difference now; moving down starts at their next payment (the portal's
// settings). Only between blog tiers 1 to 3, and never while the blog is
// paused for a block.
async function changePlan(user, email, subId, tier) {
  const a = await athleteOf(user, email);
  if (!a || !/^sub_\w+$/.test(subId) || ![1, 2, 3].includes(tier)) return json({ error: "That plan could not be found." }, 404);
  const { data: mine } = await train().from("enrolments").select("id, tier, paused_for_purchase")
    .eq("athlete_id", a.id).eq("stripe_subscription_id", subId).in("status", ["active", "past_due"]).limit(1);
  const e = mine?.[0];
  if (!e || e.tier > 3) return json({ error: "That plan could not be found." }, 404);
  if (e.paused_for_purchase) return json({ error: "Your blog is paused while you do your block. You can change your plan once it is back." }, 400);
  if (e.tier === tier) return json({ error: "You're on that plan already." }, 400);
  // one TGC blog plan (Nathan, 13 Dec 2026): Tier 2 is no longer for sale,
  // and Tier 1 and Tier 2 are the same plan
  if (tier === 2) return json({ error: "That plan is not on sale." }, 400);
  if (e.tier <= 2 && tier <= 2) return json({ error: "You're on that plan already." }, 400);
  const { data: price } = await train().from("stripe_prices").select("price_id")
    .eq("tier", tier).eq("active", true).like("price_id", "price_%").limit(1).maybeSingle();
  if (!price?.price_id) return json({ error: "That plan is not on sale." }, 400);
  const s = await stripe.subscriptions.retrieve(subId);
  const item = s.items?.data?.[0];
  if (!item) return json({ error: "That plan could not be found." }, 404);
  const end = item.current_period_end || s.current_period_end;

  // A downgrade waits for their next payment date (Nathan, 6 Nov 2026): no
  // refund or credit, the plan they paid for (feedback included) runs to
  // the end of the month, and the next payment is the lower price. Stripe
  // switches the price then, and the app follows (stripe-webhook.mjs).
  if (tier < e.tier) {
    if (s.cancel_at_period_end) return json({ error: "Your plan is set to end. Keep it first, then change it." }, 400);
    const sched = s.schedule
      ? await stripe.subscriptionSchedules.retrieve(typeof s.schedule === "string" ? s.schedule : s.schedule.id)
      : await stripe.subscriptionSchedules.create({ from_subscription: subId });
    await stripe.subscriptionSchedules.update(sched.id, {
      end_behavior: "release",
      phases: [
        // still in their free days (a move or comeback offer): they stay
        // free to the end. Without trial_end Stripe ended the free days and
        // charged at once (Caroline Muhlemann, 18 Nov 2026)
        { items: [{ price: item.price.id, quantity: 1 }], start_date: sched.phases[0].start_date, end_date: end,
          ...(s.status === "trialing" && s.trial_end ? { trial_end: s.trial_end } : {}),
          metadata: s.metadata || {} },
        { items: [{ price: price.price_id, quantity: 1 }], iterations: 1, proration_behavior: "none",
          metadata: { ...(s.metadata || {}), tier: String(tier) } },
      ],
    });
    return json({ scheduled: true, on: new Date(end * 1000).toISOString().slice(0, 10), name: TIER[tier] });
  }

  // an upgrade starts now; a downgrade waiting for the month end is dropped
  if (s.schedule) await stripe.subscriptionSchedules.release(typeof s.schedule === "string" ? s.schedule : s.schedule.id);
  const session = await stripe.billingPortal.sessions.create({
    customer: typeof s.customer === "string" ? s.customer : s.customer.id,
    return_url: site("/learn/#programming"),
    flow_data: {
      type: "subscription_update_confirm",
      subscription_update_confirm: { subscription: subId, items: [{ id: item.id, price: price.price_id, quantity: 1 }] },
      after_completion: { type: "redirect", redirect: { return_url: site("/learn/#programming") } },
    },
  });
  return json({ url: session.url });
}

// Keep my current plan: drops a downgrade waiting for the month end
async function keepPlan(user, email, subId) {
  const a = await athleteOf(user, email);
  if (!a || !/^sub_\w+$/.test(subId)) return json({ error: "That plan could not be found." }, 404);
  const { data: mine } = await train().from("enrolments").select("id")
    .eq("athlete_id", a.id).eq("stripe_subscription_id", subId).in("status", ["active", "past_due"]).limit(1);
  if (!mine?.length) return json({ error: "That plan could not be found." }, 404);
  const s = await stripe.subscriptions.retrieve(subId);
  if (s.schedule) await stripe.subscriptionSchedules.release(typeof s.schedule === "string" ? s.schedule : s.schedule.id);
  // cancelled at the period end: carry on as before (Nathan, 7 Nov 2026)
  if (s.cancel_at_period_end || s.cancel_at) await stripe.subscriptions.update(subId, { cancel_at_period_end: false, ...(s.cancel_at && !s.cancel_at_period_end ? { cancel_at: "" } : {}) });
  return json({ ok: true });
}

// Stripe's own page for one of their plans: change plan, card, or cancel.
// A blog paused for a block (Nathan, 1 Nov 2026) opens straight onto
// "update card" or "cancel" only: changing the plan then would switch the
// blog back on with no charge, and the block runs start to finish.
async function portal(user, email, subId, only) {
  const a = await athleteOf(user, email);
  if (!a || !/^sub_\w+$/.test(subId)) return json({ error: "That plan could not be found." }, 404);
  const { data: mine } = await train().from("enrolments").select("id, paused_for_purchase")
    .eq("athlete_id", a.id).eq("stripe_subscription_id", subId)
    .in("status", ["consulting", "active", "past_due", "paused"]).limit(1);
  if (!mine?.length) return json({ error: "That plan could not be found." }, 404);
  const paused = !!mine[0].paused_for_purchase;
  const s = await stripe.subscriptions.retrieve(subId);
  // Update billing information and Cancel my plan open Stripe straight on
  // that step (Nathan, 6 Nov 2026); a paused blog only ever gets those two
  const step = only === "cancel" || only === "card" ? only : paused ? "card" : "";
  const flow = !step ? null
    : step === "cancel" ? { type: "subscription_cancel", subscription_cancel: { subscription: subId },
        after_completion: { type: "redirect", redirect: { return_url: site("/learn/#programming") } } }
    : { type: "payment_method_update",
        after_completion: { type: "redirect", redirect: { return_url: site("/learn/#programming") } } };
  const session = await stripe.billingPortal.sessions.create({
    customer: typeof s.customer === "string" ? s.customer : s.customer.id,
    return_url: site("/learn/#programming"),
    ...(flow ? { flow_data: flow } : {}),
  });
  return json({ url: session.url });
}

export default watch("learn-account", __watched);
