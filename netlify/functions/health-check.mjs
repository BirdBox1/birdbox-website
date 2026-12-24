import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { canDraw } from "../lib/coach-card-layout.js";
// netlify/functions/health-check.mjs
//
// The hourly health check (Nathan, 30 Nov 2026). Faults like the hoodie
// lookup (broken 27 Nov, found when a customer wrote in) and the coach
// share pictures (broken 8 Nov) ran for days because the site hid the
// error. Every hour this runs the real customer journeys without buying
// anything, checks that what should have happened did, and emails info@
// one list of anything wrong. Nothing wrong: no email.
//
// It only reads. It never books, charges, emails a customer or changes a
// record. A problem that is still there next hour is listed again, so
// at most one email an hour.
//
//   1. Shared code, run for real   hoodie, 50% offers, learner history,
//                                  run for a recent real booker; any
//                                  database error inside them is caught
//                                  even where the code would hide it
//   2. Public pages' data          every database read the seminar,
//                                  course and directory pages make, run
//                                  as a signed-out visitor
//   3. Pages and pictures          the main pages, Learn, the programming
//                                  app, a coach share card, link previews
//   4. Should have happened        seminar online course given, online
//                                  course sales enrolled and welcomed,
//                                  gift cards sent, hoodies ordered, course
//                                  and sequence emails, coach and WhatsApp
//                                  alerts
//   5. Payments                    Stripe events our website or app has
//                                  not accepted (seminar, online course,
//                                  programming and gift card sales)
//   6. Background jobs             drip and weekly emails, trial endings,
//                                  WhatsApp, Brevo list updates
//   7. Emails                      emails that bounced or failed to send
//   8. Server functions            crashes and server errors recorded by
//                                  every function (lib/watch.mjs)

// Every database call made by the shared code goes through this, so an
// error is seen even when the code itself swallows it. It must be in
// place before that code is loaded, which is why the code below is
// loaded with import() inside the check and not at the top.
const dbErrors = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const res = await realFetch(input, init);
  const url = typeof input === "string" ? input : input?.url || String(input);
  if (url.includes("/rest/v1/") && res.status >= 400) {
    let body = "";
    try { body = (await res.clone().text()).slice(0, 300); } catch {}
    dbErrors.push(`${res.status} ${url.split("/rest/v1/")[1].split("?")[0]}: ${body}`);
  }
  return res;
};

const SITE = "https://birdboxcoaching.com";
const APP = "https://app.birdboxcoaching.com";
const SUPABASE_URL = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY || "sb_publishable_GOrQSPEuHhbKLQMgqsATvg_rKpro7uZ";
const HOUR = 3600000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

const __watched = async () => {
  const { db, sendMail, esc, OFFICE } = await import("../lib/directory.mjs");
  const problems = [];
  const add = (area, what) => problems.push({ area, what: String(what).slice(0, 600) });

  // Each check on its own: one failing never stops the rest.
  const run = async (area, fn) => {
    dbErrors.length = 0;
    try { await fn((what) => add(area, what)); }
    catch (err) { add(area, `The check itself failed: ${err?.message || err}`); }
    for (const e of dbErrors.splice(0)) add(area, `Database error: ${e}`);
  };

  // 1. Shared code, run for real -----------------------------------------
  await run("Free hoodie lookup", async () => {
    const { hoodieBookings, hoodieOfferOn } = await import("../lib/hoodie.mjs");
    if (!hoodieOfferOn()) return;
    const { data } = await db.from("registrations").select("email")
      .eq("status", "active").not("email", "is", null)
      .order("created_at", { ascending: false }).limit(1);
    if (data?.[0]) await hoodieBookings(data[0].email); // throws on error
  });

  await run("50% offers (Learn and portal)", async () => {
    const { discountsFor } = await import("../lib/learn-pass.mjs");
    const { data } = await db.from("registrations").select("email")
      .eq("attended", true).not("email", "is", null)
      .order("created_at", { ascending: false }).limit(1);
    if (data?.[0]) await discountsFor({ id: "00000000-0000-0000-0000-000000000000", user_metadata: {} }, data[0].email);
  });

  await run("Learner history (past seminars, tees, welcome back)", async () => {
    const { learnerHistory } = await import("../lib/learner-history.mjs");
    const { data } = await db.from("registrations").select("email")
      .not("email", "is", null).order("created_at", { ascending: false }).limit(1);
    if (data?.[0]) await learnerHistory(data[0].email);
  });

  // 2. Public pages' data, as a signed-out visitor ------------------------
  // Read from the live pages themselves, so a page that changes is
  // checked as it is now, with no list to keep up to date here.
  await run("Public pages (signed-out visitors)", async (fail) => {
    const pages = ["/c/index.html", "/seminars/", "/tgc/", "/tcc/", "/tgc/level-1/", "/tgc/workshops/",
      "/tgc/mentorship/", "/tec/", "/twc/"];
    const reads = new Map();
    for (const p of pages) {
      const r = await realFetch(SITE + p);
      if (!r.ok) { fail(`${p} did not load (${r.status})`); continue; }
      const html = await r.text();
      for (const m of html.matchAll(/\.from\("([a-z_]+)"\)\s*\.select\(\s*"([^"]+)"/g)) {
        reads.set(`${m[1]}|${m[2]}`, p);
      }
    }
    for (const [key, page] of reads) {
      const [table, cols] = key.split("|");
      const r = await realFetch(`${SUPABASE_URL}/rest/v1/${table}?select=${encodeURIComponent(cols)}&limit=1`, {
        headers: { apikey: ANON, Authorization: `Bearer ${ANON}` },
      });
      if (!r.ok) fail(`${page}: reading ${table} fails for visitors (${r.status}) ${(await r.text()).slice(0, 200)}`);
    }
    // the next seminar's own page data
    const { data: next } = await db.from("courses").select("slug").in("status", ["published", "full"])
      .eq("archived", false).gte("starts_at", new Date().toISOString()).order("starts_at").limit(1);
    if (next?.[0]) {
      const r = await realFetch(`${SUPABASE_URL}/rest/v1/courses?select=id,title&slug=eq.${encodeURIComponent(next[0].slug)}`, {
        headers: { apikey: ANON, Authorization: `Bearer ${ANON}` },
      });
      const rows = r.ok ? await r.json() : [];
      if (!rows.length) fail(`The seminar page for ${next[0].slug} shows "not found" to visitors`);
    }
  });

  // 3. Pages and pictures --------------------------------------------------
  await run("Pages and pictures", async (fail) => {
    // `url` may be a function, so a second try gets a fresh address.
    // `retry` (ms): try once more after that wait before reporting, for
    // things that fail now and then on their own and are fine a moment
    // later (5 Dec 2026: the coach share picture failed to draw 3 times
    // in about 70 checks, each time fine on the next).
    const want = async (url, test, label, opts = {}) => {
      const { retry, ...fetchOpts } = opts;
      let problem = null;
      for (let attempt = 0; attempt < (retry ? 2 : 1); attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, retry));
        const u = typeof url === "function" ? url() : url;
        try {
          const r = await realFetch(u, { redirect: "manual", ...fetchOpts });
          if (await test(r)) return;
          problem = `${label} (${u}) gave ${r.status}`;
        } catch (err) { problem = `${label} (${u}) could not be reached: ${err.message}`; }
      }
      fail(problem);
    };
    const page = (r) => r.status === 200;
    for (const [p, label] of [["/", "Home page"], ["/seminars/", "Seminars"], ["/learn/", "BirdBox Learn"],
      ["/portal/", "Staff portal"], ["/gift/", "Gift cards"], ["/shop/", "Shop"],
      ["/tgc/programming/", "TGC programming"], ["/tcc/programming/", "TCC programming"],
      ["/tgc/trial/", "Programming trial"], ["/tgc/online-level-1/", "TGC online course"],
      ["/tcc/online-level-1/", "TCC online course"], ["/trainer-directory/", "Trainer Directory"]]) {
      await want(SITE + p, page, label);
    }
    await want(APP + "/", page, "Programming app");
    await want(SITE + "/.netlify/functions/programming-shop?country=IE",
      async (r) => r.ok && Array.isArray((await r.json()).courses), "Programming prices");
    await want(SITE + "/.netlify/functions/directory-public",
      async (r) => r.ok && ((await r.json()).coaches || []).length > 0, "Trainer Directory listing");

    // a coach share card and the link preview that points to it. Cards
    // are drawn ahead of time (coach-cards-background.mjs, every 15
    // minutes), so this checks the stored card is served, for the most
    // recently changed live coach whose card should be ready by now: a
    // photo that can be drawn, and no change in the last 45 minutes.
    let coach = null;
    try {
      const r = await fetch(SITE + "/.netlify/functions/directory-public");
      const live = new Set(r.ok ? ((await r.json()).coaches || []).filter(canDraw).map((c) => c.slug) : []);
      const settled = new Date(Date.now() - 45 * 60 * 1000).toISOString();
      const { data } = await db.from("directory_profiles").select("slug")
        .eq("visible", true).is("hidden_at", null).not("photo_path", "is", null)
        .lt("updated_at", settled).order("updated_at", { ascending: false }).limit(50);
      const pick = (data || []).find((p) => live.has(p.slug));
      if (pick) coach = [pick];
    } catch { /* the listing check above reports it */ }
    if (coach?.[0]) {
      await want(() => `${SITE}/share/coach/${coach[0].slug}.png?health=${Date.now()}`,
        (r) => r.status === 200 && (r.headers.get("content-type") || "").startsWith("image/png"),
        "Coach share picture", { retry: 5000 });
      await want(`${SITE}/trainer-directory/coach/${coach[0].slug}`,
        async (r) => r.ok && (await r.text()).includes('property="og:image"'),
        "Coach link preview", { headers: { "User-Agent": "WhatsApp/2.0" } });
    }
  });

  // 4. Should have happened ------------------------------------------------
  // Recent only (14 days), and with time to finish (30-60 minutes).
  await run("Seminar bookings: online course included", async (fail) => {
    const { data } = await db.from("registrations")
      .select("id, first_name, last_name, email, learnworlds_status, learnworlds_error, courses!registrations_course_id_fkey!inner(title, grants_online_course)")
      .eq("courses.grants_online_course", true).eq("status", "active")
      .in("payment_status", ["deposit_paid", "paid_in_full"])
      .gte("created_at", ago(14 * 24 * HOUR)).lte("created_at", ago(HOUR / 2));
    for (const r of data || []) if (r.learnworlds_status !== "enrolled") {
      fail(`${r.first_name} ${r.last_name} (${r.email}), ${r.courses.title}: online course not given (${r.learnworlds_status || "not tried"}${r.learnworlds_error ? ": " + r.learnworlds_error : ""})`);
    }
  });

  await run("Online course sales", async (fail) => {
    const { data } = await db.from("online_sales")
      .select("first_name, last_name, email, label, status, learnworlds_status, learnworlds_error, welcome_sent_at")
      .eq("status", "paid").gte("created_at", ago(14 * 24 * HOUR)).lte("created_at", ago(HOUR / 2));
    for (const s of data || []) {
      if (s.learnworlds_status !== "enrolled") fail(`${s.first_name} ${s.last_name} (${s.email}) paid for ${s.label} but is not enrolled (${s.learnworlds_error || s.learnworlds_status || "not tried"})`);
      else if (!s.welcome_sent_at) fail(`${s.first_name} ${s.last_name} (${s.email}) is enrolled on ${s.label} but the welcome email was not sent`);
    }
  });

  // Dated cards go out at 07:00 UTC (gift-card-send). send_on is a plain
  // date, so stepping back 7.5 hours means a card only counts as late once
  // that day's send has had its chance, not from midnight.
  await run("Gift cards", async (fail) => {
    const { data } = await db.from("gift_cards")
      .select("code, recipient_name, recipient_email, send_on, kind")
      .is("sent_at", null).not("recipient_email", "is", null)
      .lte("send_on", ago(7.5 * HOUR)).gte("send_on", ago(14 * 24 * HOUR));
    for (const g of data || []) fail(`Gift card ${g.code} for ${g.recipient_name || g.recipient_email} was due on ${String(g.send_on).slice(0, 10)} and has not been sent`);
  });

  await run("Free hoodie orders", async (fail) => {
    const { data } = await db.from("hoodie_claims")
      .select("email, status, error, printful_order_id, created_at").gte("created_at", ago(14 * 24 * HOUR));
    for (const c of data || []) {
      if (c.status === "failed") fail(`Hoodie for ${c.email}: the order failed (${c.error || "no reason given"})`);
      else if (!c.printful_order_id && new Date(c.created_at) < new Date(ago(HOUR))) fail(`Hoodie for ${c.email}: chosen over an hour ago, no order with Printful yet`);
    }
  });

  await run("Tees bought with a course", async (fail) => {
    const { data } = await db.from("tee_orders").select("email, label, status, updated_at, email_sent_at, created_at").in("status", ["paid", "ordering", "refunding"]);
    for (const t of data || []) {
      if (t.status !== "paid" && new Date(t.updated_at) < new Date(ago(HOUR))) fail(`${t.label} for ${t.email}: stuck at "${t.status}" for over an hour. Check it in Printful and Stripe`);
      else if (!t.email_sent_at && new Date(t.created_at) < new Date(ago(HOUR / 2)) && new Date(t.created_at) > new Date(ago(14 * 24 * HOUR))) fail(`${t.label} for ${t.email}: paid for, but the email asking for their size was not sent`);
    }
  });

  await run("Course emails (portal)", async (fail) => {
    const { data } = await db.from("course_emails")
      .select("subject, status, send_error, failed_registration_ids, updated_at, courses(title)")
      .gte("updated_at", ago(70 * 60000));
    for (const e of data || []) {
      if (e.send_error || (e.failed_registration_ids || []).length || e.status === "failed") {
        fail(`"${e.subject}" for ${e.courses?.title || "a course"}: ${e.send_error || (e.failed_registration_ids || []).length + " people not sent"}`);
      }
    }
  });

  await run("Email sequences", async (fail) => {
    const { data } = await db.from("email_sends").select("status, error, sent_at")
      .gte("sent_at", ago(70 * 60000)).not("status", "in", '("sent","delivered")');
    if (data?.length) fail(`${data.length} sequence emails not sent in the last hour (${data[0].error || data[0].status})`);
  });

  await run("Coach and WhatsApp alerts", async (fail) => {
    const { data: cn } = await db.from("coach_notifications").select("kind, error")
      .gte("sent_at", ago(70 * 60000)).neq("status", "sent");
    if (cn?.length) fail(`${cn.length} coach emails not sent in the last hour (${cn[0].error || cn[0].kind})`);
    const { data: wa } = await db.from("notifications").select("kind, whatsapp_error")
      .gte("created_at", ago(70 * 60000)).not("whatsapp_error", "is", null);
    if (wa?.length) fail(`${wa.length} WhatsApp alerts to staff failed in the last hour (${wa[0].whatsapp_error})`);
  });

  // 5. Payments -------------------------------------------------------------
  // An event Stripe still has to deliver 30 minutes on means our website
  // or the programming app turned it down: a sale that may not be booked.
  await run("Payments (Stripe)", async (fail) => {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) return fail("No Stripe key, so payments could not be checked");
    const since = Math.floor((Date.now() - 3 * HOUR) / 1000);
    const until = Math.floor((Date.now() - HOUR / 2) / 1000);
    const r = await realFetch(`https://api.stripe.com/v1/events?limit=100&created[gte]=${since}&created[lte]=${until}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    if (!r.ok) return fail(`Stripe could not be read (${r.status})`);
    const stuck = ((await r.json()).data || []).filter((e) => e.pending_webhooks > 0);
    if (stuck.length) {
      const kinds = [...new Set(stuck.map((e) => e.type))].join(", ");
      fail(`${stuck.length} Stripe events not accepted by our website or app after 30 minutes (${kinds}). A payment may not have been booked.`);
    }
  });

  // 6. Background jobs ------------------------------------------------------
  await run("Background jobs (drip and weekly emails, trials, WhatsApp, Brevo)", async (fail) => {
    const { data, error } = await db.rpc("health_background");
    if (error) { dbErrors.length = 0; return fail(`Could not read the background jobs: ${error.message}`); }
    for (const j of data.failed_runs || []) fail(`Job "${j.job}" failed: ${j.message || "no message"}`);
    for (const j of data.stale_jobs || []) fail(`Job "${j.job}" has not run since ${j.last_ok ? String(j.last_ok).slice(0, 16).replace("T", " ") : "ever"}`);
    // One failed call in an hour is a passing blip (the WhatsApp sender is
    // called every minute); three or more is a real fault.
    const calls = data.failed_calls || [];
    if (calls.length >= 3) fail(`${calls.length} calls from the database (Brevo lists and the like) failed in the last hour (${calls[0].status || "no answer"}: ${calls[0].error || ""})`);
  });

  // 8. Server functions -----------------------------------------------------
  // Every function records its crashes and server errors (lib/watch.mjs).
  // The last hour's, grouped by function.
  await run("Errors (server functions and visitors' browsers)", async (fail) => {
    const { data } = await db.from("function_errors").select("fn, status, message, path, at")
      .gte("at", ago(HOUR)).order("at", { ascending: false }).limit(500);
    // grouped by function and by what went wrong
    const groups = new Map();
    for (const e of data || []) {
      const first = String(e.message || "").split("\n")[0];
      const what = first.startsWith("Call failed:") ? first.replace(/ answered (\d+): .*/, " answered $1") : first.slice(0, 120);
      const key = e.fn + "|" + what;
      if (!groups.has(key)) groups.set(key, { fn: e.fn, status: e.status, first, n: 0 });
      groups.get(key).n++;
    }
    for (const g of [...groups.values()].slice(0, 30)) {
      const how = g.first.startsWith("Call failed:") ? "" : (g.status ? `answered ${g.status}: ` : "crashed: ");
      fail(`${g.fn}: ${g.n} time${g.n === 1 ? "" : "s"} in the last hour (${how}${g.first.slice(0, 300)})`);
    }
    if (groups.size > 30) fail(`and ${groups.size - 30} more kinds of error`);
  });

  // 7. Emails ---------------------------------------------------------------
  await run("Emails (bounced or failed)", async (fail) => {
    const key = process.env.RESEND_API_KEY;
    if (!key) return fail("No email key, so emails could not be checked");
    const r = await realFetch("https://api.resend.com/emails?limit=100", { headers: { Authorization: `Bearer ${key}` } });
    if (r.status === 401 || r.status === 403) { console.warn("health-check: the email key cannot list emails"); return; }
    if (!r.ok) return fail(`Our email service could not be read (${r.status})`);
    const since = Date.now() - 70 * 60000;
    const bad = ((await r.json()).data || []).filter((e) =>
      new Date(e.created_at).getTime() > since && ["bounced", "failed", "complained"].includes(e.last_event));
    for (const e of bad.slice(0, 10)) fail(`"${e.subject}" to ${[].concat(e.to).join(", ")}: ${e.last_event}`);
    if (bad.length > 10) fail(`and ${bad.length - 10} more`);
  });

  // The email ---------------------------------------------------------------
  if (!problems.length) { console.log("health-check: all fine"); return; }
  const byArea = new Map();
  for (const p of problems) { if (!byArea.has(p.area)) byArea.set(p.area, []); byArea.get(p.area).push(p.what); }
  const subject = `Health check: ${problems.length} problem${problems.length === 1 ? "" : "s"} (${[...byArea.keys()].slice(0, 3).join(", ")}${byArea.size > 3 ? "…" : ""})`;
  const text = ["The hourly health check found:", "",
    ...[...byArea].flatMap(([a, list]) => [a, ...list.map((w) => "- " + w), ""]),
    "Nothing has been changed. Tell Claude and it will look into it. This repeats each hour while it is still wrong."].join("\n");
  const html = `<p>The hourly health check found:</p>${[...byArea].map(([a, list]) =>
    `<p><strong>${esc(a)}</strong></p><ul>${list.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`).join("")}
<p>Nothing has been changed. Tell Claude and it will look into it. This repeats each hour while it is still wrong.</p>`;
  console.error("health-check:", JSON.stringify(problems));
  // Netlify retries the run when it takes over ~15s, so both runs would
  // email. One key per hour means Resend sends only the first.
  const hour = new Date().toISOString().slice(0, 13);
  await sendMail({ to: OFFICE, subject, text, html, onceKey: `health-check/${hour}` });
};

export const config = { schedule: "7 * * * *" };

export default watch("health-check", __watched, { calls: false });
