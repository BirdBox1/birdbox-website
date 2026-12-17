// netlify/functions/course-vat.mjs
//
// GET ?slug=tgc-level-1-oxford-2027 -> { vat: true, percent: 19 } or { vat: false }
//
// The booking page shows "+ VAT" next to the price only when checkout
// will add VAT (Nathan, 17 Dec 2026). That is decided exactly as in
// create-checkout.mjs vatForCourse(): the venue country has a vat_rates
// row with a Stripe tax rate, a rate above 0, and is not flagged
// seminars_exempt (Ireland). No row (the UK for now) means no VAT and no
// label. vat_rates is staff-only in the database, so the page asks here.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, json } from "../lib/directory.mjs";

const __watched = async (req) => {
  try {
    const slug = String(new URL(req.url).searchParams.get("slug") || "").trim();
    if (!slug) return json({ error: "Which course?" }, 400);

    const { data: course } = await db.from("courses").select("country").eq("slug", slug).maybeSingle();
    if (!course) return json({ error: "Course not found" }, 404);

    const code = String(course.country || "").trim().toUpperCase();
    if (!code) return json({ vat: false });

    const { data: row } = await db
      .from("vat_rates")
      .select("rate, stripe_tax_rate_id, seminars_exempt")
      .eq("code", code)
      .maybeSingle();

    const raw = Number(row && row.rate);
    if (!row || !row.stripe_tax_rate_id || row.seminars_exempt || !Number.isFinite(raw) || raw <= 0) {
      return json({ vat: false });
    }
    // stored as 19 or 0.19
    const percent = Number((raw <= 1 ? raw * 100 : raw).toFixed(2));
    return json({ vat: true, percent });
  } catch (err) {
    console.error("course-vat", err);
    return json({ vat: false });
  }
};

export default watch("course-vat", __watched);
