// netlify/lib/online-bolt-on.mjs
//
// The Level 1 online course added to a Level 1 seminar booking, at 50%,
// in the same payment (Nathan, 23 Dec 2026).
//
// HOW IT IS PAID follows the seminar button they press:
//   full      seminar and online course, both in full today
//   deposit   seminar deposit today (balance later, as always), and the
//             online course either in full today or on its own monthly plan
//   plan      the seminar and the online course on ONE monthly plan: each
//             month is one payment and one invoice for both
//
// VAT: the two are taxed differently and must never share a rate.
//   seminar         the VENUE's country (create-checkout.mjs vatForCourse;
//                   none for an exempt country such as Ireland)
//   online course   the BUYER's country, asked on the booking page before
//                   they pay (the same vat_rates list as every other
//                   online sale; no row, no VAT)
// So every checkout and every invoice has two lines, each with its own rate.
//
// WHERE THE MONEY IS RECORDED: registrations and payments hold only the
// seminar's share, online_sales only the online course's. A payments row
// whose card payment also paid for the online course has kind
// BOTH, and its paid_cents is the seminar's share: refunds must give back
// that amount, never the whole card payment (course-admin.mjs).
//
// Discount codes, gift cards and credits come off the seminar only.

import Stripe from "stripe";
import { randomBytes } from "node:crypto";
import { db } from "./directory.mjs";
import { enrolById } from "../functions/learnworlds.mjs";
import { loadOffer, vatList, sendWelcome } from "../functions/online-checkout.mjs";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

export const BOLT_PERCENT = 50;
export const BOLT_MONTHS = [2, 3, 4, 5, 6];
export const BOTH = "with_online"; // payments.kind and invoice metadata.pays_for
export const ONLINE_INSTALMENT = "online_instalment"; // an invoice for the online course only
const BRANDS = ["tgc", "tcc"];

const digits = (v) => String(v == null ? "" : v).replace(/\D/g, "");
const withVat = (net, percent) => net + Math.round(net * (percent || 0) / 100);

// ---------------------------------------------------------------
// before paying
// ---------------------------------------------------------------

// What the booking page can offer with this seminar, or null: Level 1
// seminars of TGC and TCC, where the online course has a price in the
// seminar's currency (not rand) and does not already come with it.
export async function boltOnFor(course) {
  const brand = String(course.brand || "").toLowerCase();
  if (course.type !== "live_seminar" || !BRANDS.includes(brand) || digits(course.level) !== "1") return null;
  if (course.grants_online_course) return null;
  const currency = String(course.currency || "").toUpperCase();
  const { prices, products } = await loadOffer(brand, "1");
  const full = prices[currency];
  if (!full || !products.length) return null;
  return {
    brand, currency, products,
    full_cents: full,
    price_cents: Math.round(full * (100 - BOLT_PERCENT) / 100),
  };
}

// The same, as the booking page needs it.
export async function boltOnForPage(course) {
  const b = await boltOnFor(course);
  if (!b) return null;
  return {
    percent_off: BOLT_PERCENT,
    full_cents: b.full_cents,
    price_cents: b.price_cents,
    months: BOLT_MONTHS,
    languages: b.products.map((p) => ({
      language: p.language,
      label: (String(p.label).match(/\(([^)]+)\)\s*$/) || [])[1] || p.label,
    })),
    vat: (await vatList()).map((v) => ({ code: v.code, rate: v.rate })),
  };
}

// Work out the online course's part of a booking. `asked` is what the page
// sent: { language, country, months }. `rate` is the seminar plan's share
// taken today, `months` and `dates` its monthly payments. Prices are always
// worked out here, never taken from the page.
export async function quoteBoltOn({ course, asked, option, months, rate, dates, addMonths, today }) {
  const b = await boltOnFor(course);
  if (!b) return { error: "The online course cannot be added to this booking." };
  const country = String(asked.country || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return { error: "Choose the country you live in, so we can work out the VAT on the online course." };
  const product = b.products.find((p) => p.language === asked.language) || (b.products.length === 1 ? b.products[0] : null);
  if (!product) return { error: "Choose a language for your online course." };
  const vat = (await vatList()).find((v) => v.code === country) || null;

  const price = b.price_cents;
  let mode = "full", now = price, parts = [];
  if (option === "plan") {
    mode = "together";
    now = Math.round(price * rate);
    parts = split(price - now, months, dates);
  } else if (option === "deposit" && asked.months) {
    const m = parseInt(asked.months, 10);
    if (!BOLT_MONTHS.includes(m)) return { error: "Choose how many monthly payments for the online course." };
    mode = "own";
    now = Math.floor(price / m);
    parts = split(price - now, m - 1, Array.from({ length: m - 1 }, (_, i) => addMonths(today, i + 1)));
  }

  const percent = vat ? vat.rate : 0;
  return {
    mode, price, now, parts, percent, country,
    rateId: vat ? vat.id : "",
    label: product.label,
    // read back by the webhook (readBoltOn). Stripe allows 500 characters a value.
    metadata: {
      bolt_on: JSON.stringify({
        mode, brand: b.brand, lang: product.language, id: product.lw_course_id,
        price, now, country, percent, rate: vat ? vat.id : "",
      }),
      bolt_on_label: product.label,
      bolt_on_parts: parts.map((p) => `${p.n}:${p.cents}:${p.due}`).join("|"),
    },
    // on the card payment itself, so the sales page can tell the two apart
    intentMetadata: {
      course_id: course.id,
      online_gross: String(withVat(now, percent)),
      online_label: product.label,
    },
  };
}

// equal payments, the last one taking the odd cents
function split(cents, months, dates) {
  const each = Math.floor(cents / months);
  return dates.slice(0, months).map((due, i) => ({
    n: i + 1, cents: i === months - 1 ? cents - each * (months - 1) : each, due,
  }));
}

export function boltOnLineItem(q, currency, lang) {
  const t = words(lang);
  const item = {
    quantity: 1,
    price_data: {
      currency,
      unit_amount: q.now,
      product_data: {
        name: q.mode === "full" ? `${q.label} — ${t.rate}` : `${q.label} — ${t.rate}, ${t.first}`,
        metadata: { part: "online" },
      },
    },
  };
  if (q.rateId) item.tax_rates = [q.rateId];
  return item;
}

// What Stripe's page says about it, above the pay button.
export function boltOnSubmit(q, money, lang) {
  const t = words(lang);
  const plus = q.percent ? t.plusVat(q.percent) : "";
  if (q.mode === "full") return t.full(money(q.price) + plus);
  // "5 × €50 plus 19% VAT", or "4 × €42.50 + €42.52" when it does not divide evenly
  const same = q.parts.filter((p) => p.cents === q.parts[0].cents);
  const last = same.length < q.parts.length ? ` + ${money(q.parts.at(-1).cents)}` : "";
  const list = `${same.length} × ${money(q.parts[0].cents)}${last}${plus}`;
  return (q.mode === "own" ? t.own : t.together)(money(q.price) + plus, money(q.now) + plus, list);
}

export const boltOnTerms = (lang) => words(lang).terms;

// ---------------------------------------------------------------
// after paying (stripe-webhook.mjs)
// ---------------------------------------------------------------

export function readBoltOn(meta) {
  if (!meta || !meta.bolt_on) return null;
  const b = JSON.parse(meta.bolt_on);
  b.label = meta.bolt_on_label || "Level 1 Online";
  b.parts = String(meta.bolt_on_parts || "").split("|").filter(Boolean).map((p) => {
    const [n, cents, due] = p.split(":");
    return { n: Number(n), cents: Number(cents), due };
  });
  return b;
}

// What the online course's line really came to on this checkout, VAT
// included, from Stripe itself.
export async function onlineShare(session) {
  const lines = await stripe.checkout.sessions.listLineItems(session.id, { limit: 10, expand: ["data.price.product"] });
  const line = lines.data.find((l) => l.price?.product?.metadata?.part === "online");
  if (!line) throw new Error("the online course line is missing from the checkout " + session.id);
  return { gross: line.amount_total, tax: line.amount_tax || 0 };
}

// Record the sale, open the course, email them, and set up its own monthly
// payments. Safe to run twice (Stripe redelivers). Never throws: the
// seminar booking must stand whatever happens here.
export async function completeBoltOn({ full, bolt, share, registrationId, email, firstName, lastName, paymentMethod, lang, alert }) {
  const who = `${firstName} ${lastName} (${email})`;
  try {
    const { data: seen, error: seenErr } = await db.from("online_sales").select("*").eq("stripe_session_id", full.id).maybeSingle();
    if (seenErr) throw new Error("online_sales: " + seenErr.message);
    let row = seen;
    let had = false;
    if (!row) {
      const { data: older } = await db.from("online_sales").select("id")
        .ilike("email", String(email).replace(/[%_\\]/g, "\\$&")).eq("brand", bolt.brand).eq("level", "1").eq("status", "paid").limit(1);
      had = !!(older && older.length);
      const { data, error } = await db.from("online_sales").insert({
        stripe_session_id: full.id,
        stripe_customer_id: typeof full.customer === "string" ? full.customer : null,
        email, first_name: firstName, last_name: lastName,
        country: bolt.country,
        brand: bolt.brand, level: "1", language: bolt.lang, lw_course_id: bolt.id, label: bolt.label,
        // "with_seminar": on one plan with the seminar, whose first payment
        // is not the same size as the others
        option: bolt.mode === "own" ? "plan" : bolt.mode === "together" ? "with_seminar" : "full",
        months: bolt.parts.length + 1,
        currency: String(full.currency || "").toUpperCase(),
        price_cents: bolt.price,
        amount_paid_cents: share.gross,
        tax_cents: share.tax,
        status: "paid",
      }).select("*").single();
      if (error) throw new Error("online_sales: " + error.message);
      row = data;
    }

    // Their 50% is used, so the email after the seminar does not sell it to
    // them again, and the portal shows the sale beside the seminar.
    const { data: reg } = await db.from("registrations").select("course_id").eq("id", registrationId).maybeSingle();
    const { error: offerErr } = await db.from("online_offers").upsert({
      token: randomBytes(18).toString("base64url"), registration_id: registrationId, course_id: reg?.course_id || null,
      brand: bolt.brand, level: "1", discount_percent: BOLT_PERCENT,
      redeemed_at: new Date().toISOString(), online_sale_id: row.id,
    }, { onConflict: "registration_id" });
    if (offerErr) console.error("bolt-on offer row:", offerErr.message);

    if (bolt.mode === "own") {
      const problems = [];
      for (const p of bolt.parts) {
        try {
          await onlineInvoice({
            customer: full.customer, paymentMethod, currency: full.currency, bolt,
            cents: p.cents, due: p.due, key: `bolt-${full.id}-${p.n}`,
            text: `${bolt.label} — payment ${p.n + 1} of ${bolt.parts.length + 1}`,
          });
        } catch (err) { problems.push(`${p.due}, ${(p.cents / 100).toFixed(2)} plus VAT: ${err.message}`); }
      }
      if (problems.length) await alert("Online course payments NOT all scheduled",
        `${who} added ${bolt.label} to their seminar on its own monthly plan. The first payment was taken, but these need setting up by hand in Stripe:\n` + problems.join("\n"));
    }

    if (row.learnworlds_status !== "enrolled") {
      const result = await enrolById({
        email, firstName, lastName, productId: bolt.id, productType: "course",
        justification: "Added to their seminar booking at 50%",
      });
      await db.from("online_sales").update({
        learnworlds_status: result.status,
        learnworlds_user_id: result.userId || null,
        learnworlds_enrolled_at: result.status === "enrolled" ? new Date().toISOString() : null,
        learnworlds_error: result.error || null,
        user_was_created: result.status === "enrolled" ? !!result.userWasCreated : null,
      }).eq("id", row.id);
      if (result.status !== "enrolled") {
        await alert("Online course SOLD with a seminar but NOT enrolled",
          `${who} added ${bolt.label} to their seminar booking and has paid, but opening the course failed:\n\n${result.error}\n\nAdd them to it by hand.`);
      } else {
        const sent = await sendWelcome({ email, first: firstName, label: bolt.label, isNew: !!result.userWasCreated, onSite: !!result.onSite, lang, offerTrial: false });
        if (sent) await db.from("online_sales").update({ welcome_sent_at: new Date().toISOString() }).eq("id", row.id);
        const money = `${(share.gross / 100).toFixed(2)} ${String(full.currency || "").toUpperCase()}`;
        await alert("Online course sold with a seminar",
          `${who} added ${bolt.label} to their seminar booking at 50% — ` +
          (bolt.mode === "full" ? `paid in full, ${money}.` : bolt.mode === "own"
            ? `on its own plan, first of ${bolt.parts.length + 1} payments, ${money}.`
            : `on one plan with the seminar, ${money} of today's payment.`) + "\n\nNothing to do.");
      }
    }

    if (seen) return;
    if (had) await alert("They may have the online course twice",
      `${who} has just added ${bolt.label} to their seminar booking, but had already bought it. Check, and refund the online course if so.`);

    // The country they chose set the VAT; the billing address is given
    // afterwards at Stripe. If the two do not agree, somebody has to look.
    const billed = full.customer_details?.address?.country || null;
    if (billed && billed !== bolt.country) {
      const real = (await vatList()).find((v) => v.code === billed);
      if ((real ? real.rate : 0) !== bolt.percent) {
        await alert("Online course VAT to check",
          `${who} said they live in ${bolt.country}, so ${bolt.label} was charged ${bolt.percent}% VAT, but their billing address is in ${billed} (${real ? real.rate : 0}%). ` +
          `Check which is right and correct the VAT if needed. The seminar's VAT is not affected.`);
      }
    }
  } catch (err) {
    console.error("bolt-on failed", full.id, err);
    await alert("Online course bought with a seminar NOT set up",
      `${who} paid for ${bolt.label} with their seminar booking, but it could not be set up:\n\n${err.message}\n\n` +
      `The seminar booking is fine. Stripe session ${full.id}.`);
  }
}

// One monthly payment for the online course on its own, taken by Stripe from
// the saved card on its date.
export async function onlineInvoice({ customer, paymentMethod, currency, bolt, cents, due, at, key, text }) {
  const invoice = await stripe.invoices.create({
    customer,
    collection_method: "charge_automatically",
    default_payment_method: paymentMethod || undefined,
    auto_advance: true,
    automatically_finalizes_at: at || Math.floor(new Date(due + "T09:00:00Z").getTime() / 1000),
    currency,
    description: text,
    metadata: { kind: ONLINE_INSTALMENT, label: bolt.label },
  }, { idempotencyKey: key });
  await stripe.invoiceItems.create({
    customer, invoice: invoice.id, amount: cents, currency, description: text,
    tax_rates: bolt.rate ? [bolt.rate] : [],
    metadata: { part: "online" },
  }, { idempotencyKey: key + "-item" });
  return invoice;
}

// The online course's line on a monthly invoice shared with the seminar.
// The invoice has no default rate: each line carries its own.
export async function addOnlineLine({ invoice, customer, currency, bolt, part, of }) {
  await stripe.invoiceItems.create({
    customer, invoice: invoice.id, amount: part.cents, currency,
    description: `${bolt.label} — payment ${part.n + 1} of ${of}`,
    tax_rates: bolt.rate ? [bolt.rate] : [],
    metadata: { part: "online" },
  });
}

// what a shared invoice says about itself
export const bothMetadata = (bolt, part) => ({
  pays_for: BOTH,
  online_net: String(part.cents),
  online_gross: String(withVat(part.cents, bolt.percent)),
  online_percent: String(bolt.percent),
  online_rate: bolt.rate || "",
  online_label: bolt.label,
});

// The seminar's share of a paid invoice, VAT included.
export function seminarShare(invoice) {
  const paid = invoice.amount_paid ?? invoice.total ?? 0;
  if (invoice.metadata?.pays_for !== BOTH) return paid;
  return Math.max(0, paid - Number(invoice.metadata.online_gross || 0));
}

// ---------------------------------------------------------------
// the seminar is cancelled, the online course is not
// ---------------------------------------------------------------
// Take the seminar off a monthly invoice they share, and keep collecting the
// online course. A draft just loses the seminar line. One Stripe has already
// tried and failed to charge cannot be changed, so it is voided and the
// online part is asked for again tomorrow.
export async function keepOnlineOnly(inv) {
  const md = inv.metadata || {};
  const label = md.online_label || "Level 1 Online";
  if (inv.status === "draft") {
    const items = await stripe.invoiceItems.list({ invoice: inv.id, limit: 20 });
    const seminar = items.data.filter((i) => i.metadata?.part === "seminar");
    if (!seminar.length) throw new Error("the seminar line was not found on invoice " + inv.id);
    for (const i of seminar) await stripe.invoiceItems.del(i.id);
    await stripe.invoices.update(inv.id, {
      description: label,
      metadata: { kind: ONLINE_INSTALMENT, label, registration_id: "", course_id: "", course_slug: "", sequence: "",
        pays_for: "", online_net: "", online_gross: "", online_percent: "", online_rate: "", online_label: "" },
    });
    return;
  }
  if (inv.status !== "open") return;
  await stripe.invoices.voidInvoice(inv.id);
  await onlineInvoice({
    customer: typeof inv.customer === "string" ? inv.customer : inv.customer.id,
    paymentMethod: typeof inv.default_payment_method === "string" ? inv.default_payment_method : inv.default_payment_method?.id,
    currency: inv.currency, bolt: { label, rate: md.online_rate }, cents: Number(md.online_net),
    at: Math.floor(Date.now() / 1000) + 86400, key: `bolt-again-${inv.id}`, text: label,
  });
}

// ---------------------------------------------------------------
// a payment for the online course on its own did not go through
// ---------------------------------------------------------------
export const isOnlineInstalment = (invoice) => invoice?.metadata?.kind === ONLINE_INSTALMENT;

export async function onOnlineInstalmentFailed(invoice, alert, givenUp) {
  await alert(givenUp ? "Online course payment unpaid — action needed" : "Online course plan — payment failed",
    `A monthly payment for ${invoice.metadata.label} ${givenUp ? "has failed every retry and is still unpaid" : "failed"}. They added the course to a seminar booking.\n\n` +
    `Customer: ${invoice.customer_name || ""} ${invoice.customer_email || ""}\n` +
    `Amount: ${((invoice.amount_due || 0) / 100).toFixed(2)} ${String(invoice.currency || "").toUpperCase()}\n` +
    `Stripe invoice: ${invoice.number || invoice.id}\n\n` +
    (givenUp ? "Contact them, and decide whether to close their course." : "Stripe will retry and email them a link to update their card."));
}

// ---------------------------------------------------------------
// the words on Stripe's page, in the language they are booking in
// ---------------------------------------------------------------
function words(lang) { return T[lang] || T.en; }
const T = {
  en: {
    rate: "seminar rate (50% off)", first: "first payment", plusVat: (p) => ` plus ${p}% VAT`,
    full: (price) => `Your online course (${price}) is paid in full today.`,
    own: (price, now, list) => `Your online course (${price}) has its own monthly payments: ${now} today, then monthly ${list}, from this card.`,
    together: (price, now, list) => `Your online course (${price}) is on the same plan: ${now} in today's payment, then monthly ${list}, taken together with the seminar as one payment.`,
    terms: "I ask for access to the online course to start straight away, and understand that I lose my right to cancel it and that it is non-refundable once access has been given.",
  },
  es: {
    rate: "tarifa de seminario (50% de descuento)", first: "primer pago", plusVat: (p) => ` más ${p}% de IVA`,
    full: (price) => `Tu curso online (${price}) se paga completo hoy.`,
    own: (price, now, list) => `Tu curso online (${price}) tiene sus propios pagos mensuales: ${now} hoy y después, cada mes, ${list}, con esta tarjeta.`,
    together: (price, now, list) => `Tu curso online (${price}) va en el mismo plan: ${now} en el pago de hoy y después, cada mes, ${list}, junto con el seminario en un solo pago.`,
    terms: "Pido que el acceso al curso online empiece de inmediato y entiendo que pierdo mi derecho de desistimiento sobre él y que no es reembolsable una vez dado el acceso.",
  },
  fr: {
    rate: "tarif séminaire (50 % de réduction)", first: "premier paiement", plusVat: (p) => ` + ${p} % de TVA`,
    full: (price) => `Votre cours en ligne (${price}) est payé en totalité aujourd’hui.`,
    own: (price, now, list) => `Votre cours en ligne (${price}) a ses propres paiements mensuels : ${now} aujourd’hui, puis chaque mois ${list}, sur cette carte.`,
    together: (price, now, list) => `Votre cours en ligne (${price}) suit le même échéancier : ${now} dans le paiement d’aujourd’hui, puis chaque mois ${list}, prélevés avec le séminaire en un seul paiement.`,
    terms: "Je demande que l’accès au cours en ligne commence immédiatement et je comprends que je perds mon droit de rétractation pour ce cours et qu’il n’est pas remboursable une fois l’accès donné.",
  },
  it: {
    rate: "tariffa seminario (50% di sconto)", first: "primo pagamento", plusVat: (p) => ` più IVA ${p}%`,
    full: (price) => `Il tuo corso online (${price}) viene pagato per intero oggi.`,
    own: (price, now, list) => `Il tuo corso online (${price}) ha i suoi pagamenti mensili: ${now} oggi, poi ogni mese ${list}, da questa carta.`,
    together: (price, now, list) => `Il tuo corso online (${price}) segue lo stesso piano: ${now} nel pagamento di oggi, poi ogni mese ${list}, insieme al seminario in un unico pagamento.`,
    terms: "Chiedo che l’accesso al corso online inizi subito e capisco di perdere il diritto di recesso su di esso e che non è rimborsabile una volta dato l’accesso.",
  },
  de: {
    rate: "Seminarpreis (50 % Rabatt)", first: "erste Rate", plusVat: (p) => ` zzgl. ${p} % MwSt.`,
    full: (price) => `Dein Online-Kurs (${price}) wird heute vollständig bezahlt.`,
    own: (price, now, list) => `Dein Online-Kurs (${price}) hat eigene monatliche Raten: ${now} heute, dann monatlich ${list}, von dieser Karte.`,
    together: (price, now, list) => `Dein Online-Kurs (${price}) läuft über denselben Ratenplan: ${now} in der heutigen Zahlung, dann monatlich ${list}, zusammen mit dem Seminar in einer Zahlung.`,
    terms: "Ich möchte, dass der Zugang zum Online-Kurs sofort beginnt, und verstehe, dass ich damit mein Widerrufsrecht dafür verliere und er nach Freischaltung nicht erstattet wird.",
  },
  pt: {
    rate: "preço de seminário (50% de desconto)", first: "primeiro pagamento", plusVat: (p) => ` mais IVA de ${p}%`,
    full: (price) => `O teu curso online (${price}) é pago na totalidade hoje.`,
    own: (price, now, list) => `O teu curso online (${price}) tem os seus próprios pagamentos mensais: ${now} hoje, depois todos os meses ${list}, neste cartão.`,
    together: (price, now, list) => `O teu curso online (${price}) segue o mesmo plano: ${now} no pagamento de hoje, depois todos os meses ${list}, junto com o seminário num só pagamento.`,
    terms: "Quero que o acesso ao curso online comece de imediato e compreendo que perco o direito de livre resolução sobre ele e que não é reembolsável depois de desbloqueado.",
  },
  pl: {
    rate: "stawka seminaryjna (50% zniżki)", first: "pierwsza płatność", plusVat: (p) => ` plus ${p}% VAT`,
    full: (price) => `Twój kurs online (${price}) jest dziś opłacany w całości.`,
    own: (price, now, list) => `Twój kurs online (${price}) ma własne płatności miesięczne: ${now} dziś, potem co miesiąc ${list}, z tej karty.`,
    together: (price, now, list) => `Twój kurs online (${price}) jest w tym samym planie: ${now} w dzisiejszej płatności, potem co miesiąc ${list}, razem z seminarium w jednej płatności.`,
    terms: "Chcę, aby dostęp do kursu online rozpoczął się natychmiast, i rozumiem, że tracę prawo do odstąpienia od umowy w jego zakresie, a po odblokowaniu nie podlega on zwrotowi.",
  },
  ja: {
    rate: "セミナー参加者特別価格（50%オフ）", first: "初回のお支払い", plusVat: (p) => `＋VAT ${p}%`,
    full: (price) => `オンラインコース（${price}）は本日全額のお支払いです。`,
    own: (price, now, list) => `オンラインコース（${price}）は個別の月々払いです：本日${now}、その後毎月 ${list} をこのカードから請求します。`,
    together: (price, now, list) => `オンラインコース（${price}）は同じ月々払いに含まれます：本日のお支払いのうち${now}、その後毎月 ${list} をセミナーとまとめて1回で請求します。`,
    terms: "オンラインコースの受講をすぐに開始することを希望し、それにより同コースの撤回権を失うこと、また利用開始後は返金されないことを理解しています。",
  },
  ko: {
    rate: "세미나 참가자 요금 (50% 할인)", first: "첫 결제", plusVat: (p) => ` + VAT ${p}%`,
    full: (price) => `온라인 과정(${price})은 오늘 전액 결제됩니다.`,
    own: (price, now, list) => `온라인 과정(${price})은 별도의 월 분할 결제입니다: 오늘 ${now}, 이후 매월 ${list}이 이 카드로 결제됩니다.`,
    together: (price, now, list) => `온라인 과정(${price})은 같은 분할 결제에 포함됩니다: 오늘 결제 금액 중 ${now}, 이후 매월 ${list}이 세미나와 함께 한 번에 결제됩니다.`,
    terms: "온라인 과정을 즉시 시작하기를 원하며, 이로 인해 해당 과정의 청약 철회권을 잃고 과정이 열린 후에는 환불되지 않는다는 것을 이해합니다.",
  },
  "zh-tw": {
    rate: "研習課程學員價（5 折）", first: "首期付款", plusVat: (p) => `，另加 ${p}% 增值稅`,
    full: (price) => `你的線上課程（${price}）今天一次付清。`,
    own: (price, now, list) => `你的線上課程（${price}）單獨分期付款：今天 ${now}，之後每月 ${list}，由此卡扣款。`,
    together: (price, now, list) => `你的線上課程（${price}）納入同一個分期計畫：今天付款中的 ${now}，之後每月 ${list}，與研習課程合併為一筆扣款。`,
    terms: "我要求立即開通線上課程，並了解我將因此失去該課程的解約權，且開通後不予退款。",
  },
  "zh-cn": {
    rate: "研修课程学员价（5 折）", first: "首期付款", plusVat: (p) => `，另加 ${p}% 增值税`,
    full: (price) => `你的线上课程（${price}）今天一次付清。`,
    own: (price, now, list) => `你的线上课程（${price}）单独分期付款：今天 ${now}，之后每月 ${list}，由此卡扣款。`,
    together: (price, now, list) => `你的线上课程（${price}）纳入同一个分期计划：今天付款中的 ${now}，之后每月 ${list}，与研修课程合并为一笔扣款。`,
    terms: "我要求立即开通线上课程，并了解我将因此失去该课程的解约权，且开通后不予退款。",
  },
  nl: {
    rate: "seminartarief (50% korting)", first: "eerste betaling", plusVat: (p) => ` plus ${p}% btw`,
    full: (price) => `Je online cursus (${price}) wordt vandaag volledig betaald.`,
    own: (price, now, list) => `Je online cursus (${price}) heeft eigen maandelijkse betalingen: ${now} vandaag, daarna maandelijks ${list}, van deze kaart.`,
    together: (price, now, list) => `Je online cursus (${price}) valt onder hetzelfde betaalplan: ${now} in de betaling van vandaag, daarna maandelijks ${list}, samen met het seminar in één betaling.`,
    terms: "Ik wil dat de toegang tot de online cursus direct begint en begrijp dat ik daarmee mijn herroepingsrecht ervoor verlies en dat de cursus na het openen niet wordt terugbetaald.",
  },
};
