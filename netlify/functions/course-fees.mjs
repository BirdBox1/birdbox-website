// netlify/functions/course-fees.mjs
//
// Stripe's fees on each seminar's payments, for the admin course
// cards' "after VAT and fees" figure (Nathan, 2 Dec 2026). Admin only.
//
// POST { course_ids: [...] }  →  { fees: { <course_id>: { fee_cents,
//   gross_cents } }, pending }
//
// Every Stripe payment we hold an id for is looked up once and kept in
// course_stripe_fees (a fee never changes once charged):
//   - the website checkout session      registrations.stripe_session_id
//   - balances and monthly payments     payments.stripe_payment_intent_id
//                                       (or stripe_invoice_id when there
//                                       is no payment intent)
//   - group invoices for places         invoices.stripe_invoice_id
//   - portal payment plans              the deposit's checkout session
//                                       (invoices.checkout_session_id), then
//                                       the instalments, found by Stripe search on the
//                                       instalments' portal_invoice_id;
//                                       looked at again after 12 hours,
//                                       as new instalments get paid
// The same payment reached two ways (a session and its payment intent)
// is counted once. Money that never went through Stripe — imports,
// bank transfers — has no fee.
//
// Each call looks up at most LOOKUPS_PER_CALL new ones and says how
// many are left, so the portal calls again until it has them all.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { fxRate } from "../lib/local-price.mjs";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const LOOKUPS_PER_CALL = 60;
const AT_ONCE = 8;
const PLAN_RECHECK_MS = 12 * 3600 * 1000;

const __watched = async (request) => {
  if (request.method !== "POST") return json({ error: "Use POST" }, 405);

  const token = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
  if (!token) return json({ error: "Not signed in" }, 401);
  const { data: auth, error: authErr } = await supabase.auth.getUser(token);
  if (authErr || !auth || !auth.user) return json({ error: "Not signed in" }, 401);
  const { data: me } = await supabase.from("staff")
    .select("id, role, active").eq("id", auth.user.id).maybeSingle();
  if (!me || !me.active || me.role !== "admin") return json({ error: "Only an admin can see this" }, 403);

  const body = await request.json().catch(() => ({}));
  const ids = [...new Set((body.course_ids || []).filter((x) => typeof x === "string"))].slice(0, 300);
  if (!ids.length) return json({ fees: {}, pending: 0 });

  const refs = await refsFor(ids);

  const { data: have, error: haveErr } = await supabase.from("course_stripe_fees")
    .select("ref, looked_up_at").in("ref", refs.map((r) => r.ref));
  if (haveErr) throw new Error("course_stripe_fees: " + haveErr.message);
  const seen = new Map((have || []).map((h) => [h.ref, h.looked_up_at]));

  const now = Date.now();
  const todo = refs.filter((r) => {
    if (!seen.has(r.ref)) return true;
    return r.kind === "plan" && now - new Date(seen.get(r.ref)).getTime() > PLAN_RECHECK_MS;
  });
  const batch = todo.slice(0, LOOKUPS_PER_CALL);

  for (let i = 0; i < batch.length; i += AT_ONCE) {
    const rows = await Promise.all(batch.slice(i, i + AT_ONCE).map(lookUp));
    const good = rows.filter(Boolean);
    if (good.length) {
      const { error } = await supabase.from("course_stripe_fees").upsert(good, { onConflict: "ref" });
      if (error) throw new Error("course_stripe_fees: " + error.message);
    }
  }

  return json({
    fees: await totals(ids, refs),
    eur: await eurRates(body.currencies),
    pending: todo.length - batch.length, added: batch.length,
  });
};

// Today's ECB rate into euro for each currency asked for, so the card
// can show a pound, rand or Australian-dollar course in euro too. A
// rate that cannot be had is left out — the card then shows no euro.
async function eurRates(currencies) {
  const out = {};
  const want = [...new Set((currencies || []).map((c) => String(c).toUpperCase()))]
    .filter((c) => /^[A-Z]{3}$/.test(c) && c !== "EUR").slice(0, 20);
  await Promise.all(want.map(async (c) => {
    try { out[c] = await fxRate(c, "EUR"); } catch (err) { console.error(err.message); }
  }));
  return out;
}

// Every Stripe id we hold for these courses.
async function refsFor(ids) {
  const out = new Map();
  const add = (ref, course_id, kind) => { if (ref && !out.has(ref)) out.set(ref, { ref, course_id, kind }); };

  // Only bookings the card counts as money in: not cancelled, refunded
  // or failed — the same rule as the card's received figure, so the
  // fees match the money they sit beside.
  const regs = await all(supabase.from("registrations")
    .select("id, course_id, stripe_session_id, status, payment_status").in("course_id", ids));
  const regCourse = {};
  for (const r of regs) {
    if ((r.status || "active") !== "active") continue;
    if (r.payment_status === "refunded" || r.payment_status === "failed") continue;
    regCourse[r.id] = r.course_id;
    add(r.stripe_session_id, r.course_id, "session");
  }

  const regIds = Object.keys(regCourse);
  for (let i = 0; i < regIds.length; i += 200) {
    const pays = await all(supabase.from("payments")
      .select("registration_id, status, stripe_payment_intent_id, stripe_invoice_id")
      .in("registration_id", regIds.slice(i, i + 200))
      .in("status", ["paid", "refunded"]));
    for (const p of pays) {
      const cid = regCourse[p.registration_id];
      if (p.stripe_payment_intent_id) add(p.stripe_payment_intent_id, cid, "pi");
      else add(p.stripe_invoice_id, cid, "invoice");
    }
  }

  const invs = await all(supabase.from("invoices")
    .select("id, course_id, kind, status, plan_state, paid_cents, stripe_invoice_id, checkout_session_id")
    .in("course_id", ids));
  for (const inv of invs) {
    if (inv.kind === "plan") {
      if ((inv.paid_cents || 0) > 0) {
        // The deposit is a checkout session; the monthly payments are
        // invoices found by search.
        add(inv.checkout_session_id, inv.course_id, "session");
        add("plan:" + inv.id, inv.course_id, "plan");
      }
    } else if (inv.status === "paid") {
      add(inv.stripe_invoice_id, inv.course_id, "invoice");
    }
  }
  return [...out.values()];
}

async function all(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data || [];
}

// One Stripe id → its fee, in the currency the person paid in.
async function lookUp(r) {
  const row = {
    ref: r.ref, course_id: r.course_id, payment_intent: null, currency: null,
    gross_cents: 0, fee_cents: 0, found: false, looked_up_at: new Date().toISOString(),
  };
  try {
    if (r.kind === "plan") {
      const portalId = r.ref.slice(5);
      const res = await stripe.invoices.search({
        query: `metadata['portal_invoice_id']:'${portalId}' AND status:'paid'`,
        limit: 100,
      });
      for (const inv of res.data) {
        if (!inv.charge) continue;
        const ch = await stripe.charges.retrieve(
          typeof inv.charge === "string" ? inv.charge : inv.charge.id,
          { expand: ["balance_transaction"] });
        addCharge(row, ch);
      }
      return row;
    }

    let charge = null;
    if (r.kind === "session") {
      const s = await stripe.checkout.sessions.retrieve(r.ref,
        { expand: ["payment_intent.latest_charge.balance_transaction"] });
      charge = s.payment_intent && s.payment_intent.latest_charge;
    } else if (r.kind === "pi") {
      const pi = await stripe.paymentIntents.retrieve(r.ref,
        { expand: ["latest_charge.balance_transaction"] });
      charge = pi.latest_charge;
    } else {
      const inv = await stripe.invoices.retrieve(r.ref,
        { expand: ["charge.balance_transaction"] });
      charge = inv.charge;
    }
    if (charge && typeof charge === "object") addCharge(row, charge);
  } catch (err) {
    // Not on this Stripe account (old academy, deleted) — nothing to
    // count. Anything else is a real failure and is retried next time.
    if (err && err.code === "resource_missing") return row;
    console.error("course-fees lookup failed for", r.ref, err.message);
    return null;
  }
  return row;
}

function addCharge(row, ch) {
  if (!ch || !ch.paid) return;
  const bt = ch.balance_transaction;
  if (!bt || typeof bt !== "object") return;
  // Stripe takes its fee in the account's own currency. Put it back
  // into what the person paid in, so it sits beside the course's money.
  const rate = bt.exchange_rate || 1;
  row.found = true;
  row.currency = (ch.currency || "").toUpperCase();
  row.payment_intent = row.payment_intent || (typeof ch.payment_intent === "string"
    ? ch.payment_intent : ch.payment_intent && ch.payment_intent.id) || null;
  // a payment that also bought the online course or a tee: the seminar's share only
  const mine = ch.amount ? 1 - Math.min(1, ((Number(ch.metadata?.online_gross) || 0) + (Number(ch.metadata?.tee_gross) || 0)) / ch.amount) : 1;
  row.gross_cents += Math.round((ch.amount || 0) * mine);
  row.fee_cents += Math.round((bt.fee || 0) / rate * mine);
}

// Per course, counting each payment intent once. Only the payments
// that still count (a booking cancelled since keeps its stored row,
// but drops out here).
async function totals(ids, refs) {
  const current = new Set(refs.map((r) => r.ref));
  const rows = await all(supabase.from("course_stripe_fees")
    .select("ref, course_id, payment_intent, gross_cents, fee_cents, found")
    .in("course_id", ids));
  const out = {};
  const counted = new Set();
  for (const r of rows) {
    if (!r.found || !current.has(r.ref)) continue;
    if (r.payment_intent) {
      if (counted.has(r.payment_intent)) continue;
      counted.add(r.payment_intent);
    }
    const t = (out[r.course_id] = out[r.course_id] || { fee_cents: 0, gross_cents: 0 });
    t.fee_cents += r.fee_cents;
    t.gross_cents += r.gross_cents;
  }
  return out;
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status, headers: { "content-type": "application/json" },
  });
}

export default watch("course-fees", __watched);
