// netlify/functions/online-checkout.mjs
//
// Selling the online courses on birdboxcoaching.com, so people never
// have to buy on the LearnWorlds page. LearnWorlds only hosts the
// course; the money comes through our own Stripe.
//
//   GET  ?brand=tcc&level=1
//        -> { currency, country, prices: { EUR: 65000, ... }, languages, months: [3..8], vat }
//        What the sales page shows. The currency is picked from where
//        the visitor is (Netlify's geo lookup); they can change it.
//
//   POST { brand, level, language, currency, country, option: "full" | "plan", months, return_path }
//        -> { url }   the Stripe Checkout page
//
// After payment the Stripe webhook calls onOnlineSaleCompleted()
// below: it creates their academy account (or finds the one they
// have), enrols them in the course, emails them, and alerts the office.
// A brand new account gets LearnWorlds' own set-your-password email, so
// they log in and the course is already there.
//
// WHERE THINGS LIVE
//   Prices     course_prices, type 'online_course' — one row per
//              brand, level and currency. Edit a price there.
//   Courses    online_products — brand, level, language and the
//              LearnWorlds course id. Add a row to sell a new language;
//              it appears on the page by itself.
//   Sales      online_sales — one row per purchase.
//
// VAT: an online course is an electronically supplied service, taxed
// where the BUYER is. The buy box asks for their country (filled in
// from where they are browsing), and that country's rate from
// vat_rates is put on the line item, exclusive — added on top, the
// same as the seminars. No rate for the country (the US, Australia,
// Canada...) means no VAT. The country and the billing address are
// both kept on the sale as the two pieces of location evidence.
//
// PAYMENT OPTIONS
//   full   one card payment. (Klarna was removed in September 2026.)
//   plan   3 to 8 monthly card payments (buyer's choice), as a Stripe subscription
//          that cancels itself after the last one. Access is given on
//          the first payment. A failed payment alerts the office.
//
// SEMINAR OFFER (?offer=TOKEN)
//   Everyone who attended a live seminar gets a personal link in the
//   coach's follow-up email (online_offers, made by course-email-send).
//   It opens /offer/ at the seminar rate — 50% off the same brand and
//   level online course. The token is the proof they were there, so
//   nobody else can get the rate, and it is used once. The office can
//   also send it on its own from the portal (online-offer-send.mjs).
//
//   The page takes their name and billing address. The address's
//   country sets the VAT, and the address goes on the Stripe customer
//   and so on the invoice. The course itself always goes to the email
//   on the REGISTRATION — it cannot be changed on the page — so a
//   forwarded link buys nothing for anyone else.
//
//   A business can buy too: business name and VAT number. An EU
//   business outside Ireland whose VAT number the EU's VIES register
//   confirms pays no VAT (reverse charge), and the invoice says so.
//   An Irish business, or one without a valid number, pays VAT as
//   normal, with its name on the invoice. Card only.
//   full   pay the discounted price once, by card.
//   plan   2 to 6 equal monthly card payments, the first today (a
//          plain subscription, no trial). Access on the first payment.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { LANGUAGES } from "../../i18n/core.js"; // the website's translated languages
import { localise } from "../lib/email-lang.mjs";
import { trialLines } from "../lib/trial-offer.mjs";
import Stripe from "stripe";
import { createClient } from "@supabase/supabase-js";
import { enrolById, isOnSite, LEARN_URL, learnStartLink } from "./learnworlds.mjs";
import { onlineTee, teeForPage, quoteTee, readTee, teeShare, completeTee } from "../lib/tee.mjs";
import { findCard, applyCard, redeemCard } from "../lib/gift-cards.mjs";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// What the Stripe payment page says, in the course language. A language
// without its own words here still gets Stripe's page in that language,
// with our two lines of text in English.
const STRIPE_LOCALES = ["es", "fr", "it", "de", "pt"];
function stripeWords(language) {
  const es = language === "es", fr = language === "fr", it = language === "it", de = language === "de", pt = language === "pt", pl = language === "pl", ja = language === "ja", ko = language === "ko";
  return {
    locale: STRIPE_LOCALES.includes(language) ? language : "auto",
    description: es
      ? "Curso online. Acceso inmediato: te enviamos tus datos de acceso por email en cuanto pagas."
      : fr ? "Cours en ligne. Accès immédiat : vos identifiants vous sont envoyés par e-mail dès le paiement."
      : it ? "Corso online. Accesso immediato: ti inviamo i dati di accesso via email appena hai pagato."
      : ko ? "온라인 과정. 바로 이용 가능: 결제 후 로그인 정보를 이메일로 보내 드립니다."
      : ja ? "オンラインコース。すぐにご利用いただけます：お支払い後、ログイン情報をメールでお送りします。"
      : pl ? "Kurs online. Natychmiastowy dostęp: dane logowania otrzymasz e-mailem zaraz po płatności."
      : pt ? "Curso online. Acesso imediato: recebes os teus dados de acesso por e-mail assim que pagares."
      : de ? "Online-Kurs. Sofortiger Zugang: Deine Zugangsdaten bekommst du per E-Mail, sobald du bezahlt hast."
      : "Online course. Instant access — your login details are emailed as soon as you have paid.",
    terms: es
      ? "Acepto las condiciones de venta de BirdBox Coaching. Pido que el acceso empiece de inmediato " +
        "y entiendo que pierdo mi derecho de desistimiento y que el curso no es reembolsable una vez dado el acceso."
      : fr ? "J’accepte les conditions de vente de BirdBox Coaching. Je demande que l’accès commence immédiatement " +
        "et je comprends que je perds mon droit de rétractation et que le cours n’est pas remboursable une fois l’accès donné."
      : it ? "Accetto le condizioni di vendita di BirdBox Coaching. Chiedo che l’accesso inizi subito " +
        "e capisco di perdere il diritto di recesso e che il corso non è rimborsabile una volta dato l’accesso."
      : ko ? "BirdBox Coaching의 판매 약관에 동의합니다. 즉시 수강을 시작하기를 원하며, " +
        "이로 인해 청약 철회권을 잃고 과정이 열린 후에는 환불되지 않는다는 것을 이해합니다."
      : ja ? "BirdBox Coachingの販売規約に同意します。すぐに受講を開始することを希望し、" +
        "それにより撤回権を失うこと、またコースの利用開始後は返金されないことを理解しています。"
      : pl ? "Akceptuję Warunki sprzedaży BirdBox Coaching. Chcę, aby dostęp rozpoczął się natychmiast, " +
        "i rozumiem, że tracę w ten sposób prawo do odstąpienia od umowy, a po odblokowaniu kurs nie podlega zwrotowi."
      : pt ? "Aceito os Termos de Venda da BirdBox Coaching. Quero que o acesso comece de imediato " +
        "e compreendo que, com isso, perco o direito de livre resolução e que o curso não é reembolsável depois de desbloqueado."
      : de ? "Ich akzeptiere die Verkaufsbedingungen von BirdBox Coaching. Ich möchte, dass der Zugang sofort beginnt, " +
        "und verstehe, dass ich damit mein Widerrufsrecht verliere und der Kurs nach Freischaltung nicht erstattet wird."
      : "I agree to the BirdBox Coaching terms of sale. I ask for access to start straight away, " +
        "and understand that I lose my right to cancel and the course is non-refundable once access has been given.",
  };
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

// The monthly plan lengths a buyer can choose. Change here and the
// page changes too.
const PLAN_CHOICES = [3, 4, 5, 6, 7, 8];
const PLAN_MONTHS = 3; // fallback only

// The seminar offer: equal monthly payments, the first today.
const OFFER_PLAN_CHOICES = [2, 3, 4, 5, 6];

const KIND = "online_course_sale";
const ALERT_EMAIL = "info@birdboxcoaching.com";
const REPLY_TO = "info@birdboxcoaching.com";
const LMS_URL = "https://www.birdboxacademy.com";

const CURRENCIES = ["EUR", "GBP", "USD", "AUD", "CAD"];

// BLACK FRIDAY (Nathan, 20 Nov 2026): 30% off the TGC and TCC online
// courses, 27-30 November 2026, Irish time (= UTC in November). Taken
// off by itself on the buy box, no code. Never on top of the 50% seminar
// offer (that path uses its own price). A gift card still pays towards
// the sale price.
const SALE = {
  from: Date.parse("2026-11-27T00:00:00Z"),
  to: Date.parse("2026-11-30T23:59:59Z"),
  percent: 30,
  brands: ["tgc", "tcc"],
  levels: ["1"], // Level 1 online only (Nathan, 21 Nov 2026)
  key: "black_friday_2026",
};
export function saleFor(brand, level, now = Date.now()) {
  return SALE.brands.includes(String(brand || "").toLowerCase()) && SALE.levels.includes(digits(level))
    && now >= SALE.from && now <= SALE.to ? SALE : null;
}
const salePrice = (cents, sale) => (sale ? Math.round(cents * (100 - sale.percent) / 100) : cents);

// Europe pays in euro, the UK in pounds, Australia in AUD, Canada in
// CAD. Everyone else — the US and the rest of the world — in USD.
const EURO_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR",
  "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK",
  "SI", "ES", "SE", "IS", "LI", "NO", "CH", "AD", "MC", "SM", "VA", "ME",
  "AL", "BA", "MK", "RS", "XK", "MD", "UA",
]);
const GBP_COUNTRIES = new Set(["GB", "IM", "JE", "GG", "GI"]);

export function currencyForCountry(code) {
  const c = String(code || "").toUpperCase();
  if (GBP_COUNTRIES.has(c)) return "GBP";
  if (c === "AU") return "AUD";
  if (c === "CA") return "CAD";
  if (EURO_COUNTRIES.has(c)) return "EUR";
  if (!c) return "EUR";
  return "USD";
}

const digits = (v) => String(v == null ? "" : v).replace(/\D/g, "");

const __watched = async (req, context) => {
  try {
    if (req.method === "GET") {
      const params = new URL(req.url).searchParams;
      if (params.get("preview")) return await previewOffer(params.get("preview"), context);
      const token = params.get("offer");
      return token ? await seminarOffer(token, context) : await offer(req, context);
    }
    if (req.method === "POST") {
      const body = await req.json();
      if (body.preview) {
        return json({ error: "This is a preview, so it cannot take a payment. Attendees pay from their own link." }, 409);
      }
      if (body.check_gift) return await checkGift(body);
      return body.offer ? await seminarCheckout(req, body) : await checkout(req, body);
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (err) {
    console.error("online-checkout failed:", err);
    return json({ error: err.message || "Could not start checkout" }, 500);
  }
};

// ---------------------------------------------------------------
// what the page shows
// ---------------------------------------------------------------

export async function loadOffer(brand, level) {
  const { data: priceRows, error: pErr } = await supabase
    .from("course_prices")
    .select("brand, type, level, currency, price_cents")
    .eq("brand", brand)
    .eq("type", "online_course");
  if (pErr) throw new Error("Could not load prices: " + pErr.message);

  const prices = {};
  for (const r of priceRows || []) {
    const cur = String(r.currency || "").toUpperCase();
    if (digits(r.level) === digits(level) && CURRENCIES.includes(cur) && r.price_cents > 0) {
      prices[cur] = r.price_cents;
    }
  }

  const { data: prodRows, error: lErr } = await supabase
    .from("online_products")
    .select("brand, level, language, label, lw_course_id, sort")
    .eq("brand", brand)
    .eq("active", true);
  if (lErr) throw new Error("Could not load languages: " + lErr.message);

  const products = (prodRows || [])
    .filter((r) => digits(r.level) === digits(level) && r.lw_course_id)
    .sort((a, b) => (a.sort || 0) - (b.sort || 0) || String(a.label).localeCompare(String(b.label)));

  return { prices, products };
}

async function offer(req, context) {
  const url = new URL(req.url);
  const brand = String(url.searchParams.get("brand") || "").toLowerCase();
  const level = digits(url.searchParams.get("level"));
  if (!brand || !level) return json({ error: "Missing brand or level" }, 400);

  const { prices: full, products } = await loadOffer(brand, level);
  const sale = saleFor(brand, level);
  const prices = {};
  for (const k in full) prices[k] = salePrice(full[k], sale);

  let country = null;
  try { country = context?.geo?.country?.code || null; } catch (e) { country = null; }
  country = country ? String(country).toUpperCase() : null;

  const vat = await vatList();
  let currency = currencyForCountry(country);
  if (!prices[currency]) currency = prices.EUR ? "EUR" : Object.keys(prices)[0] || null;

  // True when every language of this course has moved to birdboxcoaching.com/learn/.
  const onSiteAll = products.length ? (await Promise.all(products.map((p) => isOnSite(p.lw_course_id)))).every(Boolean) : false;

  return json({
    currency,
    prices,
    on_site: onSiteAll,
    languages: products.map((p) => ({ language: p.language, label: p.label })),
    months: PLAN_CHOICES,
    country,
    vat,
    // the online course tee that can be added (lib/tee.mjs), by currency
    tees: Object.fromEntries(Object.keys(prices).map((c) => [c, teeForPage(onlineTee(brand, level, c))]).filter((x) => x[1])),
    sale: sale ? { percent: sale.percent, ends: new Date(sale.to).toISOString(), was: full } : null,
  }, 200, { "Cache-Control": "no-store" });
}

// Every VAT rate we hold, as { code, rate, id }.
// VAT numbers. Greece is EL in VAT numbers, GR everywhere else.
const EU_VAT_PREFIXES = new Set(["AT","BE","BG","CY","CZ","DE","DK","EE","EL","ES","FI","FR","HR","HU","IE","IT","LT","LU","LV","MT","NL","PL","PT","RO","SE","SI","SK","XI"]);
const euPrefix = (country) => (country === "GR" ? "EL" : country);

function taxIdFor(raw, country) {
  const v = String(raw || "").toUpperCase().replace(/[\s.\-]/g, "");
  if (!v) return null;
  const has = /^[A-Z]{2}/.test(v);
  let prefix = has ? v.slice(0, 2) : euPrefix(String(country || "").toUpperCase());
  if (prefix === "GR") prefix = "EL";
  const number = has ? v.slice(2) : v;
  const value = prefix + number;
  if (EU_VAT_PREFIXES.has(prefix)) return { type: "eu_vat", value, number, eu: true, prefix };
  if (prefix === "GB") return { type: "gb_vat", value, number, eu: false, prefix };
  return { type: null, value: String(raw).trim(), number, eu: false, prefix };
}

// The EU's own register. true = valid, false = not valid, null = the
// register (or that country's part of it) did not answer.
async function viesCheck(prefix, number) {
  try {
    const res = await fetch(
      `https://ec.europa.eu/taxation_customs/vies/rest-api/ms/${prefix}/vat/${encodeURIComponent(number)}`,
      { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const j = await res.json();
    if (j.isValid === true) return true;
    if (j.userError && j.userError !== "VALID" && j.userError !== "INVALID") return null;
    return false;
  } catch (err) {
    console.warn("VIES check failed", prefix, err.message);
    return null;
  }
}

export async function vatList() {
  const { data } = await supabase
    .from("vat_rates")
    .select("code, rate, stripe_tax_rate_id");
  return (data || [])
    .map((r) => {
      const raw = Number(r.rate) || 0;
      return {
        code: String(r.code || "").toUpperCase(),
        rate: raw <= 1 ? Math.round(raw * 10000) / 100 : raw,
        id: r.stripe_tax_rate_id || null,
      };
    })
    .filter((r) => r.code && r.rate > 0 && r.id && r.id.startsWith("txr_"));
}

// ---------------------------------------------------------------
// start the Stripe Checkout
// ---------------------------------------------------------------

async function checkout(req, body) {
  const brand = String(body.brand || "").toLowerCase();
  const level = digits(body.level);
  const language = String(body.language || "");
  const currency = String(body.currency || "").toUpperCase();
  const option = body.option === "plan" ? "plan" : "full";
  const country = String(body.country || "").toUpperCase();
  const months = option === "plan" ? parseInt(body.months, 10) : 1;
  if (!/^[A-Z]{2}$/.test(country)) return json({ error: "Choose your country" }, 400);
  if (option === "plan" && !PLAN_CHOICES.includes(months)) return json({ error: "Choose how many monthly payments" }, 400);

  if (!brand || !level) return json({ error: "Missing course" }, 400);
  if (!CURRENCIES.includes(currency)) return json({ error: "Choose a currency" }, 400);

  const { prices, products } = await loadOffer(brand, level);
  const product = products.find((p) => p.language === language) || (products.length === 1 ? products[0] : null);
  if (!product) return json({ error: "Choose a language" }, 400);

  const sale = saleFor(brand, level);
  const fullPrice = prices[currency];
  if (!fullPrice) return json({ error: `This course is not on sale in ${currency}` }, 400);
  const price = salePrice(fullPrice, sale);

  // The rate for the buyer's country, or none.
  const vatRow = (await vatList()).find((v) => v.code === country) || null;

  const origin = new URL(req.url).origin;
  const back = typeof body.return_path === "string" && body.return_path.startsWith("/") && !body.return_path.startsWith("//")
    ? body.return_path : "/";

  // A gift card pays towards the price with VAT. Paying in full, it
  // comes off as a one-off coupon (below). On a monthly plan it comes
  // off the price first and the rest is split into the payments, so the
  // buyer gets the whole value of the card.
  let gift = null;
  if (body.code) {
    gift = await giftsFor(body.code, body.code2, currency, price, vatRow);
    if (gift.error) return json({ error: gift.error }, 409);
    if (option === "plan" && gift.free) return json({ error: "Your gift card covers the whole course. Choose Pay in full." }, 400);
  }

  // The online course tee in the same payment, paid today on a plan too.
  // Not with a gift card: a card is for courses, and its discount would be
  // spread over the tee. They can buy the tee in Learn afterwards.
  let tee = null;
  if (body.tee && !gift) {
    tee = quoteTee({ tee: onlineTee(brand, level, currency), asked: body.tee, currency, lang: siteLangPath(body) ? body.lang : "", vat: await vatList() });
    if (tee.error) return json({ error: tee.error }, 400);
  }

  const planBase = gift && option === "plan" ? gift.remainingNet : price;
  const each = Math.round(planBase / months);
  if (option === "plan" && each < 100) return json({ error: "What is left after your gift card is too small to split into monthly payments. Choose Pay in full." }, 400);
  const name = product.label;

  const metadata = {
    kind: KIND,
    brand,
    level,
    language: product.language,
    lw_course_id: product.lw_course_id,
    label: product.label,
    currency,
    option,
    price_cents: String(price),
    months: String(months),
    country,
    vat_percent: vatRow ? String(vatRow.rate) : "0",
    gift_card_id: gift ? gift.card.id : "",
    gift_cents: gift ? String(gift.covered) : "",
    gift_code: gift ? gift.card.code : "",
    gift2_card_id: gift && gift.second ? gift.second.card.id : "",
    gift2_cents: gift && gift.second ? String(gift.second.covered) : "",
    gift2_code: gift && gift.second ? gift.second.card.code : "",
    sale: sale ? sale.key : "",
    full_price_cents: sale ? String(fullPrice) : "",
    ...(tee ? tee.metadata : {}),
  };

  const lineItem = {
    quantity: 1,
    price_data: {
      currency: currency.toLowerCase(),
      unit_amount: option === "plan" ? each : price,
      product_data: {
        name: (option === "plan" ? `${name} — ${months} monthly payments` : name) + (sale ? ` (Black Friday ${sale.percent}% off)` : ""),
        description: stripeWords(product.language).description,
      },
    },
  };
  if (option === "plan") lineItem.price_data.recurring = { interval: "month" };
  if (vatRow) lineItem.tax_rates = [vatRow.id];

  // bought on the Spanish site: the welcome email in Spanish (14 Dec 2026)
  if (siteLangPath(body)) metadata.site_language = body.lang;
  const session = {
    // The buyer picked their currency on our page; Stripe's Adaptive
    // Pricing would offer them another one (CHF, say) on top. Off.
    adaptive_pricing: { enabled: false },
    // Stripe's page in the course language the buyer picked.
    locale: stripeWords(product.language).locale,
    mode: option === "plan" ? "subscription" : "payment",
    payment_method_types: ["card"],
    line_items: [lineItem, ...(tee ? tee.lines : [])],
    billing_address_collection: "required",
    consent_collection: { terms_of_service: "required" },
    custom_text: {
      terms_of_service_acceptance: {
        message: stripeWords(product.language).terms,
      },
    },
    metadata,
    success_url: `${origin}${siteLangPath(body)}/online-welcome/?session_id={CHECKOUT_SESSION_ID}${(await isOnSite(product.lw_course_id)) ? "&site=1" : ""}`,
    cancel_url: `${origin}${back}`,
  };

  if (option === "plan") {
    session.subscription_data = {
      description: `${name} — ${months} monthly payments`,
      metadata,
    };
    session.custom_text.submit = {
      message:
        (gift ? `Your gift card ${gift.card.code} has been taken off the price. ` : "") +
        `You are paying the first of ${months} monthly payments today. The other ` +
        `${months - 1} are taken from this card on the same day each month, then the plan ends by itself.`,
    };
  } else {
    session.customer_creation = "always";
    session.invoice_creation = {
      enabled: true,
      invoice_data: { description: name, metadata: { kind: KIND, label: name } },
    };
    session.payment_intent_data = { description: name, ...(tee ? { metadata: tee.intentMetadata } : {}) };
  }

  // Paying in full, the card's share comes off as a one-off Stripe
  // coupon for the net amount, so Stripe adds VAT only on what is left.
  // A card that covers the lot leaves nothing to pay, and Stripe still
  // collects the address and the terms before sending them on.
  if (gift && option === "full") {
    session.discounts = [{ coupon: await giftCoupon(gift, currency) }];
  }

  const created = await stripe.checkout.sessions.create(session);
  return json({ url: created.url });
}

async function giftCoupon(gift, currency) {
  const coupon = await stripe.coupons.create({
    amount_off: gift.discountNet,
    currency: currency.toLowerCase(),
    duration: "once",
    max_redemptions: 1,
    name: `Gift card ${gift.card.code}`.slice(0, 40),
    metadata: { gift_card_id: gift.card.id },
  });
  return coupon.id;
}

async function giftFor(code, currency, price, vatRow) {
  const found = await findCard(code, currency);
  if (found.error) return { error: found.error };
  const a = applyCard(found.card, price, vatRow ? vatRow.rate : 0);
  if (a.covered <= 0) return { error: "That gift card cannot be used on this course" };
  return { card: found.card, ...a };
}

// Up to two gift cards (Nathan, 21 Nov 2026: a gift card and a Christmas
// bonus card on one course). The second pays towards what the first
// leaves; the result reads like one card (covered, remainingNet,
// discountNet, free) with the second card's share in .second.
async function giftsFor(code, code2, currency, price, vatRow) {
  const one = await giftFor(code, currency, price, vatRow);
  if (one.error || !code2) return { ...one, second: null };
  const norm = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (norm(code2) === norm(one.card.code)) return { error: "That gift card is already applied" };
  if (one.free) return { error: "Your first gift card already covers the whole course" };
  const two = await giftFor(code2, currency, one.remainingNet, vatRow);
  if (two.error) return two;
  return { ...one, remainingNet: two.remainingNet, discountNet: price - two.remainingNet, free: two.free,
    second: { card: two.card, covered: two.covered, balanceAfter: two.balanceAfter } };
}

// POST { check_gift: true, code, brand, level, currency, country }
//   or { check_gift: true, code, offer: TOKEN, currency, country }
// What a gift card would pay, for the buy box (or the seminar offer
// page, at the seminar rate) to show before checkout.
async function checkGift(body) {
  const currency = String(body.currency || "").toUpperCase();
  const country = String(body.country || "").toUpperCase();
  let price;
  if (body.offer) {
    const o = await findOffer(body.offer);
    if (!o || o.redeemed_at) return json({ ok: false, error: "This offer link is not valid any more." });
    const { prices } = await loadOffer(o.brand, o.level);
    price = prices[currency] ? discounted(prices[currency], o.discount_percent) : null;
  } else {
    const b = String(body.brand || "").toLowerCase();
    const { prices } = await loadOffer(b, digits(body.level));
    price = prices[currency] ? salePrice(prices[currency], saleFor(b, body.level)) : null;
  }
  if (!price) return json({ error: `This course is not on sale in ${currency}` }, 400);
  const vatRow = (await vatList()).find((v) => v.code === country) || null;
  const gift = body.offer ? await giftFor(body.code, currency, price, vatRow)
    : await giftsFor(body.code, body.code2, currency, price, vatRow);
  if (gift.error) return json({ ok: false, error: gift.error });
  return json({
    ok: true,
    code: gift.card.code,
    covered_cents: gift.covered,
    remaining_net_cents: gift.remainingNet,
    balance_after_cents: gift.balanceAfter,
    free: gift.free,
    second: gift.second ? { code: gift.second.card.code, covered_cents: gift.second.covered, balance_after_cents: gift.second.balanceAfter } : null,
  });
}

// ---------------------------------------------------------------
// the seminar offer: a personal link from the follow-up email
// ---------------------------------------------------------------

async function findOffer(token) {
  const t = String(token || "").trim();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(t)) return null;
  const { data } = await supabase
    .from("online_offers")
    .select("id, token, registration_id, past_certificate_id, brand, level, discount_percent, opened_at, redeemed_at, " +
            "registrations ( first_name, last_name, email, attended, status, country, source ), " +
            "past_certificates ( participant_name, email, awarded_on, revoked_at )")
    .eq("token", t)
    .maybeSingle();
  if (!data) return null;
  // From a certificate we sent through SimpleCert (Nathan, 17 Nov 2026):
  // they came, so they count as attended, for five years from the date
  // on it. The rest of the checkout reads them like a registration.
  if (!data.registrations && data.past_certificates) {
    const p = data.past_certificates;
    if (p.revoked_at) return null; // revoked (Nathan, 25 Nov 2026)
    const since = new Date();
    since.setFullYear(since.getFullYear() - 5);
    if (String(p.awarded_on) < since.toISOString().slice(0, 10)) return null;
    const n = String(p.participant_name || "").trim();
    const i = n.lastIndexOf(" ");
    data.registrations = {
      first_name: i > 0 ? n.slice(0, i) : n, last_name: i > 0 ? n.slice(i + 1) : "",
      email: p.email, attended: true, status: "active", country: null, source: "simplecert",
    };
    return data;
  }
  if (!data.registrations) return null;
  // Only somebody who actually turned up. A later "did not attend"
  // or a cancellation takes the offer away again.
  const r = data.registrations;
  if (r.attended !== true || (r.status || "active") !== "active") return null;
  return data;
}

const discounted = (cents, pct) => Math.round(cents * (100 - pct) / 100);

// What a coach's test email opens: the offer page as an attendee sees
// it, for /offer/?preview=tcc-1, with no person behind it.
const PREVIEW_COURSES = new Set(["tcc-1", "tgc-1"]);
async function previewOffer(code, context) {
  const c = String(code || "").toLowerCase();
  if (!PREVIEW_COURSES.has(c)) return json({ error: "There is no preview for that course." }, 404);
  const [brand, level] = c.split("-");
  return offerPayload({ brand, level, discount_percent: 50, registrations: { first_name: "", email: "" } },
    context, true);
}

async function seminarOffer(token, context) {
  const o = await findOffer(token);
  if (!o) return json({ error: "This link is not valid. Reply to the email we sent you and we will sort it out." }, 404);
  if (o.redeemed_at) return json({ redeemed: true, first_name: o.registrations.first_name || "" });
  return offerPayload(o, context, false);
}

async function offerPayload(o, context, preview) {
  const { prices, products } = await loadOffer(o.brand, o.level);
  if (!products.length || !Object.keys(prices).length) {
    return json({ error: "This course is not on sale right now. Reply to the email we sent you and we will help." }, 409);
  }

  const offerPrices = {};
  for (const [cur, cents] of Object.entries(prices)) {
    offerPrices[cur] = { full: cents, offer: discounted(cents, o.discount_percent) };
  }

  let country = null;
  try { country = context?.geo?.country?.code || null; } catch (e) { country = null; }
  country = country ? String(country).toUpperCase() : null;
  let currency = currencyForCountry(country);
  if (!offerPrices[currency]) currency = offerPrices.EUR ? "EUR" : Object.keys(offerPrices)[0];

  if (!preview && !o.opened_at) {
    await supabase.from("online_offers").update({ opened_at: new Date().toISOString() }).eq("id", o.id);
  }

  return json({
    preview,
    first_name: o.registrations.first_name || "",
    last_name: o.registrations.last_name || "",
    email: o.registrations.email || "",
    brand: o.brand,
    level: o.level,
    title: products[0].label.replace(/\s*\([^)]*\)\s*$/, ""),
    discount_percent: o.discount_percent,
    months: OFFER_PLAN_CHOICES,
    currency,
    prices: offerPrices,
    languages: products.map((p) => ({ language: p.language, label: p.label })),
    country,
    vat: await vatList(),
  }, 200, { "Cache-Control": "no-store" });
}

async function seminarCheckout(req, body) {
  const o = await findOffer(body.offer);
  if (!o) return json({ error: "This link is not valid." }, 404);
  if (o.redeemed_at) return json({ error: "This offer has already been used." }, 409);

  const language = String(body.language || "");
  const currency = String(body.currency || "").toUpperCase();
  const option = body.option === "plan" ? "plan" : "full";
  const country = String(body.country || "").toUpperCase();
  const months = option === "plan" ? parseInt(body.months, 10) : 1;
  const text = (v, max = 120) => String(v == null ? "" : v).trim().slice(0, max);
  const billName = text(body.name);
  const address = {
    line1: text(body.line1), line2: text(body.line2),
    city: text(body.city, 80), postal_code: text(body.postcode, 20), country,
  };
  if (!billName) return json({ error: "Enter your name" }, 400);
  if (!address.line1 || !address.city) return json({ error: "Enter your billing address" }, 400);
  if (!/^[A-Z]{2}$/.test(country)) return json({ error: "Choose your country" }, 400);
  if (option === "plan" && !OFFER_PLAN_CHOICES.includes(months)) return json({ error: "Choose how many monthly payments" }, 400);
  const reg = o.registrations;
  if (!reg.email) return json({ error: "There is no email on your booking. Reply to our email and we will sort it out." }, 409);
  if (!CURRENCIES.includes(currency)) return json({ error: "Choose a currency" }, 400);

  const { prices, products } = await loadOffer(o.brand, o.level);
  const product = products.find((p) => p.language === language) || (products.length === 1 ? products[0] : null);
  if (!product) return json({ error: "Choose a language" }, 400);
  if (!prices[currency]) return json({ error: `This course is not on sale in ${currency}` }, 400);

  const price = discounted(prices[currency], o.discount_percent);
  // Buying as a business: the name goes on the invoice, and a VAT
  // number the EU confirms takes the VAT off (outside Ireland).
  const isBusiness = !!body.business;
  const businessName = isBusiness ? text(body.business_name) : "";
  if (isBusiness && !businessName) return json({ error: "Enter the business name" }, 400);
  const taxId = isBusiness ? taxIdFor(body.vat_number, country) : null;
  let reverse = false;
  let viesDown = false;
  if (taxId && taxId.eu && taxId.prefix !== "IE") {
    if (taxId.prefix !== euPrefix(country)) {
      return json({ error: `That VAT number is not from ${country}. It must match the country of your billing address.` }, 400);
    }
    const check = await viesCheck(taxId.prefix, taxId.number);
    if (check === false) {
      return json({ error: "The EU VAT register does not recognise that VAT number. Check it, or leave it blank and pay with VAT." }, 400);
    }
    if (check === null) viesDown = true;
    reverse = true;
  }

  const vatRow = reverse ? null : (await vatList()).find((v) => v.code === country) || null;
  const origin = new URL(req.url).origin;
  const name = `${product.label} — seminar rate (${o.discount_percent}% off)`;

  // A gift card on top of the seminar rate: it is money already paid,
  // not a discount. Same rules as the ordinary buy box.
  let gift = null;
  if (body.code) {
    gift = await giftFor(body.code, currency, price, vatRow);
    if (gift.error) return json({ error: gift.error }, 409);
    if (option === "plan" && gift.free) return json({ error: "Your gift card covers the whole course. Choose Pay in full." }, 400);
  }
  const each = option === "plan" ? Math.round((gift ? gift.remainingNet : price) / months) : 0;
  if (option === "plan" && each < 100) return json({ error: "What is left after your gift card is too small to split into monthly payments. Choose Pay in full." }, 400);

  const metadata = {
    kind: KIND,
    brand: o.brand,
    level: o.level,
    language: product.language,
    lw_course_id: product.lw_course_id,
    label: product.label,
    currency,
    option,
    price_cents: String(price),
    months: String(months),
    country,
    vat_percent: vatRow ? String(vatRow.rate) : "0",
    reverse_charge: reverse ? "1" : "",
    offer_id: o.id,
    // Who gets the course: the person on the registration, always.
    enrol_email: reg.email,
    enrol_first: reg.first_name || "",
    enrol_last: reg.last_name || "",
    gift_card_id: gift ? gift.card.id : "",
    gift_cents: gift ? String(gift.covered) : "",
    gift_code: gift ? gift.card.code : "",
  };

  // Their billing details on a Stripe customer, so the invoice carries
  // the address that set the VAT. The email is the registration's: the
  // receipt and the course both go to them.
  const invoiceFields = [];
  if (businessName) invoiceFields.push({ name: "Attention", value: billName.slice(0, 30) });
  if (taxId && !taxId.type) invoiceFields.push({ name: "Customer VAT no.", value: taxId.value.slice(0, 30) });
  const customer = await stripe.customers.create({
    name: businessName || billName,
    email: reg.email,
    tax_exempt: reverse ? "reverse" : "none",
    invoice_settings: {
      custom_fields: invoiceFields.length ? invoiceFields : undefined,
      footer: reverse
        ? "Reverse charge: VAT to be accounted for by the recipient (Article 196, Council Directive 2006/112/EC)."
        : undefined,
    },
    address: {
      line1: address.line1,
      line2: address.line2 || undefined,
      city: address.city,
      postal_code: address.postal_code || undefined,
      country,
    },
    metadata: { offer_id: o.id, registration_id: o.registration_id || "" },
  });
  if (taxId && taxId.type) {
    try {
      await stripe.customers.createTaxId(customer.id, { type: taxId.type, value: taxId.value });
    } catch (err) {
      console.warn("Stripe rejected the VAT number", taxId.value, err.message);
      if (reverse) return json({ error: "That VAT number was not accepted. Check it, or leave it blank and pay with VAT." }, 400);
    }
  }
  if (viesDown) {
    await alert("Seminar offer — VAT number not checked",
      `${businessName} (${reg.email}) is buying ${product.label} with VAT number ${taxId.value} and no VAT ` +
      `(reverse charge), but the EU VIES register was not answering, so the number could not be checked. ` +
      `Check it at https://ec.europa.eu/taxation_customs/vies/ — if it is not valid, VAT is owed on this sale.`);
  }

  const item = (amount, title, recurring) => {
    const li = {
      quantity: 1,
      price_data: {
        currency: currency.toLowerCase(),
        unit_amount: amount,
        product_data: { name: title },
      },
    };
    if (recurring) li.price_data.recurring = { interval: "month" };
    if (vatRow) li.tax_rates = [vatRow.id];
    return li;
  };

  // bought on the Spanish site: the welcome email in Spanish (14 Dec 2026)
  if (siteLangPath(body)) metadata.site_language = body.lang;
  const session = {
    // The buyer picked their currency on our page; Stripe's Adaptive
    // Pricing would offer them another one (CHF, say) on top. Off.
    adaptive_pricing: { enabled: false },
    // Stripe's page in the course language the buyer picked.
    locale: stripeWords(product.language).locale,
    mode: option === "plan" ? "subscription" : "payment",
    payment_method_types: ["card"],
    customer: customer.id,
    consent_collection: { terms_of_service: "required" },
    custom_text: {
      terms_of_service_acceptance: {
        message: stripeWords(product.language).terms,
      },
    },
    metadata,
    success_url: `${origin}${siteLangPath(body)}/online-welcome/?session_id={CHECKOUT_SESSION_ID}${(await isOnSite(product.lw_course_id)) ? "&site=1" : ""}`,
    cancel_url: `${origin}${siteLangPath(body)}/offer/?t=${encodeURIComponent(o.token)}`,
  };

  if (option === "plan") {
    // Equal monthly payments, the first today: a plain subscription,
    // cancelled after the last payment once checkout completes.
    session.line_items = [item(each, `${name} — ${months} monthly payments`, true)];
    session.subscription_data = {
      description: `${name} — ${months} monthly payments`,
      metadata,
    };
    session.custom_text.submit = {
      message:
        (gift ? `Your gift card ${gift.card.code} has been taken off the price. ` : "") +
        `You are paying the first of ${months} monthly payments today and get access straight away. ` +
        `The other ${months - 1} are taken from this card on the same day each month, then the plan ends by itself.`,
    };
  } else {
    session.line_items = [item(price, name, false)];
    session.invoice_creation = {
      enabled: true,
      invoice_data: { description: name, metadata: { kind: KIND, label: name } },
    };
    session.payment_intent_data = { description: name };
    if (gift) session.discounts = [{ coupon: await giftCoupon(gift, currency) }];
  }

  const created = await stripe.checkout.sessions.create(session);
  return json({ url: created.url });
}

// ---------------------------------------------------------------
// called by stripe-webhook.mjs
// ---------------------------------------------------------------

export function isOnlineSale(session) {
  return !!(session && session.metadata && session.metadata.kind === KIND);
}

// The metadata of the plan a subscription invoice belongs to, if any.
// Stripe moved this field in 2025, so both places are checked.
export function onlinePlanMeta(invoice) {
  const m =
    invoice?.parent?.subscription_details?.metadata ||
    invoice?.subscription_details?.metadata ||
    null;
  return m && m.kind === KIND ? m : null;
}

// checkout.session.completed. Safe to run twice.
export async function onOnlineSaleCompleted(session) {
  const full = await stripe.checkout.sessions.retrieve(session.id, {
    expand: ["customer_details"],
  });
  const meta = full.metadata || {};
  const details = full.customer_details || {};
  // A seminar offer always enrols the person on the registration,
  // whatever name they billed under.
  const email = meta.enrol_email || details.email || full.customer_email || null;
  const parts = String(details.name || "").trim().split(/\s+/);
  let first = parts.shift() || "";
  let last = parts.join(" ");
  if (meta.enrol_email) {
    first = meta.enrol_first || first;
    last = meta.enrol_last || last;
  }
  const paid = full.payment_status === "paid" || full.payment_status === "no_payment_required";

  // One row per checkout. A second delivery finds it and stops if the
  // enrolment already went through.
  const { data: existing } = await supabase
    .from("online_sales").select("*").eq("stripe_session_id", full.id).maybeSingle();

  // The tee bought with it is not the course's money (lib/tee.mjs)
  const tee = paid ? readTee(meta) : null;
  const teePart = tee ? await teeShare(full) : { gross: 0, tax: 0 };

  let row = existing;
  if (!row) {
    const { data, error } = await supabase.from("online_sales").insert({
      stripe_session_id: full.id,
      stripe_customer_id: typeof full.customer === "string" ? full.customer : null,
      stripe_subscription_id: typeof full.subscription === "string" ? full.subscription : null,
      email,
      first_name: first || null,
      last_name: last || null,
      country: details.address?.country || meta.country || null,
      brand: meta.brand || null,
      level: meta.level || null,
      language: meta.language || null,
      lw_course_id: meta.lw_course_id || null,
      label: meta.label || null,
      option: meta.option || "full",
      months: parseInt(meta.months, 10) || 1,
      currency: meta.currency || String(full.currency || "").toUpperCase(),
      price_cents: parseInt(meta.price_cents, 10) || null,
      amount_paid_cents: full.amount_total == null ? null : full.amount_total - teePart.gross,
      tax_cents: full.total_details?.amount_tax == null ? null : full.total_details.amount_tax - teePart.tax,
      status: paid ? "paid" : "pending",
      offer_id: meta.offer_id || null,
      deposit_cents: parseInt(meta.deposit_cents, 10) || null,
    }).select("*").single();
    if (error) throw new Error("online_sales: " + error.message);
    row = data;
  }
  // A seminar offer is used once, as soon as it is paid for.
  if (paid && row.offer_id) {
    await supabase.from("online_offers")
      .update({ redeemed_at: new Date().toISOString(), online_sale_id: row.id })
      .eq("id", row.offer_id).is("redeemed_at", null);
  }
  // A gift card paid some or all of it. Safe to repeat: the database
  // takes from the card once per Stripe session.
  if (paid && meta.gift_card_id) {
    await redeemCard({
      cardId: meta.gift_card_id,
      cents: Number(meta.gift_cents || 0),
      session: full.id,
      usedFor: "online " + (meta.label || meta.lw_course_id),
      // Online courses are taxed where the buyer is.
      vatCountry: meta.country,
      vatPercent: meta.vat_percent,
    });
  }
  if (paid && meta.gift2_card_id) {
    await redeemCard({
      cardId: meta.gift2_card_id,
      cents: Number(meta.gift2_cents || 0),
      session: full.id,
      usedFor: "online " + (meta.label || meta.lw_course_id),
      vatCountry: meta.country,
      vatPercent: meta.vat_percent,
    });
  }
  if (tee) {
    await completeTee({ full, tee, share: teePart, onlineSaleId: row.id, email, firstName: first, lastName: last,
      lang: meta.site_language, learnLink: learnStartLink(email), alert });
  }
  if (row.learnworlds_status === "enrolled") return;

  if (!paid) {
    await alert("Online course checkout not paid yet",
      `${email} completed checkout for ${meta.label} but Stripe reports it as ${full.payment_status}. ` +
      `They have NOT been enrolled. Check Stripe.`);
    return;
  }

  // The plan stops itself after the last payment. No credit is made
  // for the final part-month.
  if (row.stripe_subscription_id && row.option === "plan") {
    try {
      const sub = await stripe.subscriptions.retrieve(row.stripe_subscription_id);
      const months = row.months || PLAN_MONTHS;
      // The first monthly payment (the end of a trial, if a plan ever
      // has one; otherwise the start of the plan).
      const anchor = new Date((sub.trial_end || sub.billing_cycle_anchor) * 1000);
      const end = new Date(anchor);
      end.setUTCMonth(end.getUTCMonth() + months - 1);
      end.setUTCDate(end.getUTCDate() + 15);
      await stripe.subscriptions.update(row.stripe_subscription_id, {
        cancel_at: Math.floor(end.getTime() / 1000),
        proration_behavior: "none",
      });
    } catch (err) {
      console.error("Could not set the plan end date", err);
      await alert("Online course plan — END DATE NOT SET",
        `The monthly plan for ${email} (${meta.label}) could not be set to stop after ${row.months} payments:\n\n` +
        `${err.message}\n\nOpen the subscription in Stripe and set it to cancel after the last payment.`);
    }
  }

  const result = await enrolById({
    email,
    firstName: first,
    lastName: last,
    productId: row.lw_course_id,
    productType: "course",
    justification: `Bought on birdboxcoaching.com (${row.option === "plan" ? "monthly plan" : "paid in full"})`,
  });

  await supabase.from("online_sales").update({
    learnworlds_status: result.status,
    learnworlds_user_id: result.userId || null,
    learnworlds_enrolled_at: result.status === "enrolled" ? new Date().toISOString() : null,
    learnworlds_error: result.error || null,
    user_was_created: result.status === "enrolled" ? !!result.userWasCreated : null,
  }).eq("id", row.id);

  const money = `${(((full.amount_total || 0) - teePart.gross) / 100).toFixed(2)} ${String(full.currency || "").toUpperCase()}`;
  const how = (row.option === "plan"
    ? `first of ${row.months} monthly payments`
    : "paid in full") + (row.offer_id ? ", seminar rate" : "") +
    (meta.gift_code ? `, gift card ${meta.gift_code} paid ${(Number(meta.gift_cents) / 100).toFixed(2)}` : "") +
    (tee ? `, plus a ${tee.label} (${(teePart.gross / 100).toFixed(2)})` : "") +
    (meta.gift2_code ? `, gift card ${meta.gift2_code} paid ${(Number(meta.gift2_cents) / 100).toFixed(2)}` : "");

  if (result.status !== "enrolled") {
    await alert("Online course SOLD but NOT enrolled",
      `${first} ${last} (${email}) bought ${row.label} on the website (${how}, ${money}), ` +
      `but the academy enrolment failed:\n\n${result.error}\n\n` +
      `Enrol them by hand in LearnWorlds, or send them an online course invoice marked paid.`);
    return;
  }

  const welcomed = await sendWelcome({ email, first, label: row.label, isNew: !!result.userWasCreated, onSite: !!result.onSite, lang: meta.site_language });
  if (welcomed) {
    await supabase.from("online_sales").update({ welcome_sent_at: new Date().toISOString() }).eq("id", row.id);
  }

  await alert("Online course sold",
    `${first} ${last} (${email}) bought ${row.label} on the website — ${how}, ${money}. ` +
    (result.onSite
      ? "The course is on birdboxcoaching.com/learn/ — they have been emailed how to log in."
      : result.userWasCreated
        ? "A new academy account was created and they have been sent the set-your-password email."
        : "They already had an academy account; the course has been added to it.") +
    "\n\nNothing to do.");
}

// invoice.payment_failed on a monthly plan.
export async function onOnlinePlanFailed(invoice) {
  const meta = onlinePlanMeta(invoice);
  if (!meta) return;
  await alert("Online course plan — payment failed",
    `A monthly payment for ${meta.label} failed.\n\n` +
    `Customer: ${invoice.customer_name || ""} ${invoice.customer_email || ""}\n` +
    `Amount: ${((invoice.amount_due || 0) / 100).toFixed(2)} ${String(invoice.currency || "").toUpperCase()}\n` +
    `Stripe invoice: ${invoice.number || invoice.id}\n\n` +
    `Stripe will retry and email them a link to update their card. If it keeps failing, ` +
    `decide whether to remove their course access in LearnWorlds.`);
}

// ---------------------------------------------------------------
// helpers
// ---------------------------------------------------------------

// offerTrial: false when their booking confirmation already offers it.
async function sendWelcome({ email, first, label, isNew, onSite, lang, offerTrial = true }) {
  const key = process.env.RESEND_API_KEY;
  if (!key || !email) return false;

  const trial = offerTrial ? await trialLines(email) : [];
  const lines = [
    `Hi ${first || "there"},`,
    "",
    `Thank you — your payment has come through and ${label} is now in your account.`,
    "",
  ];
  if (onSite) {
    lines.push(
      "Your course is on our website. Tap this link to open it — the first time, it sets up your account and logs you straight in:",
      "",
      learnStartLink(email),
      "",
      "The course is waiting under Online courses. Once you are in, set a password so you can log in any time.",
      `Later, log in at ${LEARN_URL} with this email address: ${email}`,
      "",
      "Any problems getting in, just reply to this email.",
      "",
      ...trial,
      "BirdBox Coaching",
    );
  } else if (isNew) {
    lines.push(
      "We have set up your BirdBox Academy account for you. You will get a separate email from",
      "BirdBox Academy with a link to set your password (check spam if it has not arrived in a",
      "few minutes). Once your password is set, log in and the course is already there waiting:",
    );
  } else {
    lines.push(
      "You already have a BirdBox Academy account, so the course has been added to it. Log in",
      "with your usual email and password:",
    );
  }
  if (!onSite) lines.push(
    LMS_URL,
    "",
    `Log in with this email address: ${email}`,
    "",
    "Any problems getting in, just reply to this email.",
    "",
    ...trial,
    "BirdBox Coaching",
  );

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.CONFIRM_FROM || process.env.ALERT_FROM || REPLY_TO,
        to: [email],
        reply_to: REPLY_TO,
        ...(() => {
          const out = localise({ subject: `You're in — ${label}`, text: lines.join("\n") }, lang, [label, first, email]);
          if (out.missing.length) console.error("online welcome sent in English to", email, "— no translation yet for:", out.missing);
          return { subject: out.subject, text: out.text };
        })(),
      }),
    });
    return res.ok;
  } catch (err) {
    console.error("Could not send online course welcome", err);
    return false;
  }
}

// for the local email checks (.emailtest)
export { sendWelcome };

async function alert(subject, body) {
  const key = process.env.RESEND_API_KEY;
  if (!key) { console.warn("ALERT:", subject, body); return; }
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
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

// Bought on the Spanish site (/es/...): back to the Spanish pages after
// paying (Nathan, 14 Dec 2026). Anything else returns to English as before.
function siteLangPath(body) {
  return LANGUAGES.includes(body && body.lang) ? "/" + body.lang : "";
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extra },
  });
}

export default watch("online-checkout", __watched);
