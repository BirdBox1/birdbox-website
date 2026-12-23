// netlify/functions/learn-tee.mjs
//
// The tee they paid for with a seminar or online course, in BirdBox Learn
// (Nathan, 23 Dec 2026; see lib/tee.mjs). Signed in with the Learn login.
//
// GET            -> { orders: [{ id, label, country, status, size, sizes, ... }] }
// GET ?check=1   -> { tees }   no login: the sizes Printful has for each tee
// POST { id, size, recipient }  -> { ok }
//
// The country is the one they paid postage and VAT for, so it cannot be
// changed here. The order is confirmed with Printful at once.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, json, userFrom, sendMail, esc, OFFICE } from "../lib/directory.mjs";
import { teeSizes, teePictures, sellableTees, placeTeeOrder } from "../lib/tee.mjs";
import { localise } from "../lib/email-lang.mjs";

const clean = (v, max = 100) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const NEEDS_STATE = new Set(["US", "CA", "AU", "JP"]); // Printful needs a state for these

const __watched = async (req) => {
  if (req.method === "GET" && new URL(req.url).searchParams.get("check") === "1") {
    const tees = {};
    await Promise.all(sellableTees().map(async (k) => {
      try { tees[k] = (await teeSizes(k)).map((s) => s.size); } catch (e) { tees[k] = "error: " + e.message; }
    }));
    return json({ tees });
  }
  const user = await userFrom(req);
  if (!user) return json({ error: "Please log in again." }, 401);
  const email = String(user.email || "").trim().toLowerCase();

  try {
    const { data: rows, error } = await db.from("tee_orders").select("*").eq("email", email).in("status", ["paid", "ordering", "ordered"]);
    if (error) throw error;

    if (req.method === "GET") {
      const orders = await Promise.all((rows || []).map(async (r) => {
        let sizes = [], problem = null;
        if (r.status === "paid") {
          try { sizes = (await teeSizes(r.tee_key)).map((s) => s.size); } catch (e) { console.error("tee sizes", r.tee_key, e.message); }
          if (!sizes.length) problem = "The sizes could not be loaded just now. Please try again in a few minutes.";
        }
        return { id: r.id, key: r.tee_key, label: r.label, name: r.name, country: r.country, status: r.status, size: r.size, sizes, problem,
          created_at: r.created_at, ordered_at: r.ordered_at, ...teePictures(r.tee_key) };
      }));
      return json({ orders });
    }
    if (req.method !== "POST") return json({ error: "Not allowed" }, 405);

    const body = await req.json().catch(() => ({}));
    const order = (rows || []).find((r) => r.id === body.id);
    if (!order) return json({ error: "We could not find this tee on your login." }, 404);
    if (order.status !== "paid") return json({ error: "This tee has already been ordered." }, 409);
    const variant = (await teeSizes(order.tee_key)).find((s) => s.size === body.size);
    if (!variant) return json({ error: "Please choose a size." }, 400);

    const r = body.recipient || {};
    const recipient = {
      name: clean(r.name, 80), address1: clean(r.address1), address2: clean(r.address2) || undefined,
      city: clean(r.city, 60), state_code: clean(r.state_code, 10).toUpperCase() || undefined,
      zip: clean(r.zip, 20), country_code: order.country, phone: clean(r.phone, 30) || undefined, email,
    };
    if (!recipient.name || !recipient.address1 || !recipient.city || !recipient.zip) {
      return json({ error: "Please fill in your name, address, town or city and postcode." }, 400);
    }
    if (NEEDS_STATE.has(order.country) && !recipient.state_code) {
      return json({ error: "Please add your state or province code (for example CA or NSW)." }, 400);
    }

    // Held first, so a double tap can never order two.
    const { data: held } = await db.from("tee_orders").update({ status: "ordering", size: variant.size, recipient, updated_at: new Date().toISOString() })
      .eq("id", order.id).eq("status", "paid").select("id").maybeSingle();
    if (!held) return json({ error: "This tee has already been ordered." }, 409);

    let made;
    try { made = await placeTeeOrder({ order, variantId: variant.id, recipient }); }
    catch (e) {
      // let them fix the address and try again
      await db.from("tee_orders").update({ status: "paid" }).eq("id", order.id);
      console.error("Printful tee order failed", email, e.message);
      return json({ error: "Printful could not take the order: " + e.message + " Please check your address and try again, or write to info@birdboxcoaching.com." }, 400);
    }
    const cost = made?.costs ? `${made.costs.total} ${made.costs.currency || ""}`.trim() : null;
    const { error: saveErr } = await db.from("tee_orders").update({
      status: "ordered", printful_order_id: made?.id || null, printful_cost: cost, ordered_at: new Date().toISOString(),
    }).eq("id", order.id);
    if (saveErr) console.error("tee ordered but not saved", order.id, saveErr.message);

    const what = `${order.label} · ${variant.size}`;
    const addr = [recipient.name, recipient.address1, recipient.address2, recipient.city, recipient.state_code, recipient.zip, recipient.country_code].filter(Boolean);
    const first = (order.name || recipient.name).split(" ")[0];
    const mail = localise({
      subject: "Your BirdBox tee is ordered",
      text: `Hi ${first},\n\nYour tee is ordered:\n\n${what}\n\nWe will send your tee to:\n${addr.join("\n")}\n\nYour tee is printed to order, so please allow 2 to 3 weeks. You will get a tracking email once it ships.\n\nAny questions, just reply to this email.\n\nBirdBox Coaching`,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;max-width:560px">
<p>Hi ${esc(first)},</p><p>Your tee is ordered:</p>
<p style="border-left:3px solid #4FA8DE;padding-left:14px"><strong>${esc(what)}</strong></p>
<p>We will send your tee to:<br>${addr.map(esc).join("<br>")}</p>
<p>Your tee is printed to order, so please allow 2 to 3 weeks. You will get a tracking email once it ships.</p>
<p>Any questions, just reply to this email.</p><p>BirdBox Coaching</p></div>`,
    }, req.headers.get("x-bb-lang") || order.site_language, [what, first, ...addr]);
    if (mail.missing.length) console.error("tee email sent in English to", email, "— no translation yet for:", mail.missing);
    await sendMail({ to: email, subject: mail.subject, text: mail.text, html: mail.html });
    await sendMail({
      to: OFFICE, subject: `Tee ordered: ${order.name || email}`,
      text: `${order.name || ""} <${email}> chose the size of the tee they bought with their course.\n\n${what}\nPaid ${(order.paid_cents / 100).toFixed(2)} ${order.currency}. Printful order ${made?.id || "?"}${cost ? ` (cost ${cost})` : ""}\n\nShip to:\n${addr.join("\n")}\n\nNothing to do.`,
    });
    return json({ ok: true });
  } catch (err) {
    console.error("learn-tee", err);
    return json({ error: "Something went wrong. Please try again, or write to info@birdboxcoaching.com." }, 500);
  }
};

export default watch("learn-tee", __watched);
