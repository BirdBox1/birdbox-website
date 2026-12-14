// portal/mentor/applications.js
//
// New mentees, on real data (Nathan, 2 Dec 2026): BirdBox Mentorship
// pre-registrations from /mentorship/apply/. Replaces the example board
// from intake.js. Talks only to /.netlify/functions/mentor-applications.
//
//   Needs a mentor → admin allocates; the mentor is emailed
//   Waiting for the mentor → the mentor accepts (needs open times) or can't
//   Waiting for the mentee to book → they book and pay €150 in Learn
//   Call booked → Enrolled
//
// Admins (Nathan, Michaela): everyone, allocate, accept for a mentor,
// office notes, withdraw / decline. Anyone else: only the people allocated
// to them, and accept or turn them down. On localhost it uses a pretend
// store so it can be tried safely.

const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const STAGES = [
  ["applied", "Needs a mentor"],
  ["allocated", "Waiting for the mentor to accept"],
  ["call_offered", "Waiting for the mentee to book"],
  ["call_booked", "Discovery call booked"],
  ["accepted", "Offered · waiting to confirm"],
  ["enrolled", "Enrolled for January"],
];
// "accepted" = report sent with an offer; enrolled once they confirm the subscription
const stageOf = (a) => a.status === "accepted" && a.enrolled_at ? "enrolled" : a.status;
const STATUS_LABEL = { applied: "Needs a mentor", allocated: "Waiting for mentor", call_offered: "Waiting to book", call_booked: "Call booked", accepted: "Offered", declined: "Declined", withdrawn: "Withdrawn" };
const HOUR = 3600000, DAY = 24 * HOUR;

let STATE = null;   // { me, applications, mentors, started, open, bookings, minOpen }
let LOADING = null;

// ---------- talking to the server ----------
async function api(method, body) {
  if (LOCAL) return mock(method, body);
  const { data: { session } } = await window.MENTOR_DB.auth.getSession();
  if (!session) throw new Error("Please sign in again.");
  const res = await fetch("/.netlify/functions/mentor-applications", {
    method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || "Something went wrong.");
  return out;
}
async function load(force) {
  if (STATE && !force) return STATE;
  if (!LOADING) LOADING = api("GET").then((s) => { STATE = s; LOADING = null; badge(); return s; }).catch((e) => { LOADING = null; throw e; });
  return LOADING;
}

// ---------- pretend store for localhost ----------
const ISO = (ms) => new Date(ms).toISOString();
const NOW = Date.now();
const MK = {
  open: { nat: 6, mic: 1, bar: 0, dan: 4 },
  mentors: [
    { id: "nat", name: "Nathan Bird", email: "nathan@example.com", price: 85, founder: true, tz: "Europe/Paris", places: 6 },
    { id: "mic", name: "Michaela Dotterweich", email: "michaela@example.com", price: 70, tz: "Europe/Berlin", places: 4 },
    { id: "bar", name: "Barney Linssen", email: "barney@example.com", price: 70, tz: "Europe/Madrid", places: 0 },
    { id: "dan", name: "Dane Leavy", email: "dane@example.com", price: 70, tz: "America/New_York", places: 3 },
  ],
  bookings: { b1: { id: "b1", starts_at: ISO(NOW - 5 * 60000), ends_at: ISO(NOW + 55 * 60000), status: "booked", transcript_ready_at: ISO(NOW) } },
  reports: {},
  refunds: [{ id: "r1", mentee_name: "Kim Lee", mentee_email: "kim@example.com", starts_at: ISO(NOW + 4 * DAY), cancelled_at: ISO(NOW - 2 * HOUR), cancel_reason: "Cancelled by mentee more than 48 hours before · refund €145 to approve" }],
  apps: [
    { id: "a1", email: "rachel@example.com", first_name: "Rachel", last_name: "Kim", phone: "+1 6175550101", country: "US", tz: "America/New_York", status: "applied", preferred_mentor: "dan", mentor_id: null, created_at: ISO(NOW - 1 * DAY),
      answers: { role: "Head coach", years: "3–5", gym: "Harbor CrossFit, Boston", help: ["Leading a coaching team", "Feedback and cueing"], why: "I've just become head coach and want to lead my team better without losing my own coaching.", quals: "CF-L2, TCC Level 1", times: ["Weekday lunchtimes"], heard: "Instagram" }, office_notes: "" },
    { id: "a2", email: "jonas@example.com", first_name: "Jonas", last_name: "Berg", phone: "+47 41234567", country: "NO", tz: "Europe/Oslo", status: "applied", preferred_mentor: null, mentor_id: null, created_at: ISO(NOW - 6 * HOUR), business_name: "Nordic Strength AS", vat_number: "NO999999999", vat_checked: "unchecked",
      mentor_reply_note: "Michaela Dotterweich: full until February", answers: { role: "Gym owner", years: "6–10", gym: "Nordic Strength, Oslo", help: ["Gymnastics", "Running my gym", "Member retention"], why: "Coaching handstands and muscle-ups to masters athletes, and keeping them.", quals: "TGC Level 1", times: ["Weekend mornings"], heard: "A friend" }, office_notes: "" },
    { id: "a3", email: "lena@example.com", first_name: "Lena", last_name: "Fischer", phone: "+49 15123456789", country: "DE", tz: "Europe/Berlin", status: "allocated", preferred_mentor: "mic", mentor_id: "nat", created_at: ISO(NOW - 4 * DAY), allocated_at: ISO(NOW - 3 * DAY),
      answers: { role: "Class coach", years: "1–2", gym: "Box Süd, Munich", help: ["Feedback and cueing", "Confidence"], why: "I want to give feedback that actually changes how people move.", times: ["Evenings"], heard: "TCC Level 1" }, office_notes: "Asked about paying monthly." },
    { id: "a4", email: "tom@example.com", first_name: "Tom", last_name: "Walsh", country: "IE", tz: "Europe/Dublin", status: "call_offered", preferred_mentor: "dan", mentor_id: "dan", created_at: ISO(NOW - 6 * DAY), allocated_at: ISO(NOW - 5 * DAY), mentor_replied_at: ISO(NOW - 1 * DAY),
      answers: { role: "Personal trainer", years: "Under 1", help: ["Confidence", "Communication"], times: ["Mornings"] }, office_notes: "" },
    { id: "a5", email: "ana@example.com", first_name: "Ana", last_name: "Silva", country: "PT", tz: "Europe/Lisbon", status: "call_booked", preferred_mentor: null, mentor_id: "nat", booking_id: "b1", created_at: ISO(NOW - 9 * DAY), allocated_at: ISO(NOW - 8 * DAY), mentor_replied_at: ISO(NOW - 7 * DAY),
      answers: { role: "Head coach", years: "6–10", help: ["Programming", "Leading a coaching team"], times: ["Afternoons"] }, office_notes: "" },
  ],
};
async function mock(method, b = {}) {
  await new Promise((r) => setTimeout(r, 150));
  const live = ["applied", "allocated", "call_offered", "call_booked", "accepted"];
  MK.mentors.forEach((m) => { m.taken = MK.apps.filter((a) => a.mentor_id === m.id && live.includes(a.status)).length; m.placesLeft = Math.max(0, m.places - m.taken); });
  if (method === "GET") return JSON.parse(JSON.stringify({ me: { id: "nat", name: "Nathan Bird (local test)", admin: true }, applications: MK.apps, mentors: MK.mentors, started: 1, open: MK.open, bookings: MK.bookings, minOpen: 3, refunds: MK.refunds, reports: MK.reports }));
  if (b.action === "approve_refund") { MK.refunds = MK.refunds.filter((r) => r.id !== b.booking_id); return { ok: true }; }
  const a = MK.apps.find((x) => x.id === b.id); if (!a) throw new Error("Application not found.");
  const m = MK.mentors.find((x) => x.id === (b.mentor_id || a.mentor_id));
  if (b.action === "preview_allocate") return { open: MK.open[m.id], minOpen: 3, email: { to: m.email, subject: `New mentee waiting for you: ${a.first_name} ${a.last_name}`,
    text: `Hi ${m.name.split(" ")[0]},\n\n${a.first_name} ${a.last_name} has been allocated to you for BirdBox Mentorship, starting Monday 4 January 2027. Please accept them, or let us know you can't, in the mentor portal under New mentees.\n\nTo accept, you need at least 3 open times for a discovery call in the next 2 weeks, so set your availability first if you haven't.\n\n(their answers)\n\nMentor portal: https://birdboxcoaching.com/portal/mentor/#new\n\nBirdBox Coaching` } };
  if (b.action === "allocate") { Object.assign(a, { mentor_id: m.id, status: "allocated", allocated_at: ISO(Date.now()), mentor_replied_at: null }); return { ok: true, sent: !!b.email_mentor }; }
  if (b.action === "accept") { if ((MK.open[a.mentor_id] || 0) < 3) throw new Error(`You need at least 3 open discovery-call times in the next 2 weeks (you have ${MK.open[a.mentor_id] || 0}). Add availability in Calendar & availability first.`); Object.assign(a, { status: "call_offered", mentor_replied_at: ISO(Date.now()) }); return { ok: true, sent: true }; }
  if (b.action === "cant_take") { if (!b.reason) throw new Error("Say briefly why, so we can find them the right mentor."); Object.assign(a, { status: "applied", mentor_reply_note: `${m.name}: ${b.reason}`, mentor_id: null }); return { ok: true }; }
  if (b.action === "note") { a.office_notes = b.office_notes; return { ok: true }; }
  if (b.action === "set_status") { a.status = b.status; if (b.status === "applied") a.mentor_id = null; return { ok: true }; }
  throw new Error("Unknown action.");
}

// ---------- helpers ----------
const COUNTRY = (() => { try { const d = new Intl.DisplayNames(["en-GB"], { type: "region" }); return (c) => (c ? d.of(c) : "") || c || ""; } catch { return (c) => c || ""; } })();
const nowIn = (tz) => { try { return new Date().toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }); } catch { return ""; } };
const when = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const callTime = (iso, tz) => { const d = new Date(iso); const o = (x) => d.toLocaleString("en-GB", { timeZone: tz || undefined, ...x }); return `${o({ weekday: "short", day: "numeric", month: "short" })}, ${o({ hour: "2-digit", minute: "2-digit", hour12: false })}`; };
const ago = (iso) => { const d = Math.floor((Date.now() - Date.parse(iso)) / DAY); return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`; };
const waited = (iso) => { const h = Math.floor((Date.now() - Date.parse(iso)) / HOUR); return h < 24 ? `${h} hours` : `${Math.floor(h / 24)} day${h < 48 ? "" : "s"}`; };
const nameOf = (a) => `${a.first_name || ""} ${a.last_name || ""}`.trim() || a.email;
const mentorName = (id) => STATE.mentors.find((m) => m.id === id)?.name || "their mentor";
const first = (s) => String(s || "").split(" ")[0];
const pre = (t) => `<pre style="white-space:pre-wrap;font:inherit;margin:0">${esc(t)}</pre>`;

function badge() {
  const el = document.getElementById("ct-alloc"); if (!el || !STATE) return;
  const n = STATE.me.admin ? STATE.applications.filter((a) => a.status === "applied").length : 0;
  el.textContent = n || ""; el.classList.toggle("hidden", !n);
  // a mentor's own: people waiting for them to accept (admins too, as mentors)
  const nn = document.getElementById("ct-new");
  if (nn) { const k = STATE.applications.filter((a) => a.status === "allocated" && a.mentor_id === STATE.me.id).length; nn.textContent = k || ""; nn.classList.toggle("hidden", !k); }
}
// app.js redraws the nav counts from its example data on every page; put ours back after it.
if (typeof window.counts === "function") { const orig = window.counts; window.counts = () => { orig(); badge(); }; }

function details(a, admin) {
  const x = a.answers || {};
  const pref = a.preferred_mentor ? mentorName(a.preferred_mentor) : "No preference";
  return `<div class="small" style="background:var(--rule2);border-radius:6px;padding:9px 11px;line-height:1.55">
      ${x.why ? `<div style="margin-bottom:6px">“${esc(x.why)}”</div>` : ""}
      <b>Role:</b> ${esc(x.role || "-")} · ${esc(x.years || "-")} years${x.gym ? ` · ${esc(x.gym)}` : ""}<br>
      <b>Help with:</b> ${(x.help || []).map((h) => `<span class="chip" style="margin:2px 2px 0 0">${esc(h)}</span>`).join("") || "-"}<br>
      <b>Best times:</b> ${esc((x.times || []).join(", ") || "-")}<br>
      <b>Preferred mentor:</b> ${esc(pref)}
    </div>
    <details class="small"><summary class="muted" style="cursor:pointer">More</summary>
      <div style="padding:6px 2px;line-height:1.6">
        <b>Email:</b> <a href="mailto:${esc(a.email)}">${esc(a.email)}</a><br>
        ${a.phone ? `<b>Phone / WhatsApp:</b> ${esc(a.phone)}<br>` : ""}
        <b>Qualifications:</b> ${esc(x.quals || "-")}<br>
        <b>Heard about us:</b> ${esc(x.heard || "-")}<br>
        ${admin && a.business_name ? `<b>Business:</b> ${esc(a.business_name)}${a.vat_number ? ` · VAT ${esc(a.vat_number)} (${esc(a.vat_checked || "not checked")})${a.reverse_charge ? " · reverse charge" : ""}` : ""}<br>` : ""}
        <b>Pre-registered:</b> ${when(a.created_at)} (${ago(a.created_at)})
      </div></details>`;
}

function mentorOptions(a) {
  const list = [...STATE.mentors].sort((m, n) => (n.id === a.preferred_mentor) - (m.id === a.preferred_mentor) || n.placesLeft - m.placesLeft || m.name.localeCompare(n.name));
  return list.map((m) => `<option value="${m.id}" ${m.id === (a.mentor_id || a.preferred_mentor) ? "selected" : ""}>${esc(m.name)} · ${m.placesLeft} of ${m.places} places left · €${m.price}${m.id === a.preferred_mentor ? " · their choice" : ""}</option>`).join("");
}

// Accept / can't take, with the mentor's open times shown.
function answerBox(a, asAdmin) {
  const open = STATE.open?.[a.mentor_id], min = STATE.minOpen || 3;
  const enough = open == null || open >= min;
  const who = asAdmin && a.mentor_id !== STATE.me.id ? ` for ${esc(first(mentorName(a.mentor_id)))}` : "";
  return `<div class="stack" style="gap:6px;border-top:1px solid var(--rule);padding-top:8px">
      <div class="small">${open == null ? "" : `<span class="chip ${enough ? "good" : "warn"}">${open} open discovery-call time${open === 1 ? "" : "s"} in the next 2 weeks</span> `}${enough ? "" : `<span class="small muted">Needs ${min}. <a href="#calendar">Add availability ›</a></span>`}</div>
      <div class="row" style="gap:8px"><button class="btn ${enough ? "pri" : ""}" data-accept="${a.id}">Accept${who}</button><button class="btn ghost" data-cant="${a.id}">Can't take them</button></div>
      <div class="small muted">Accepting emails ${esc(first(a.first_name) || "them")} to book a discovery call from these times.</div>
    </div>`;
}

function stageLine(a) {
  const b = a.booking_id ? STATE.bookings?.[a.booking_id] : null;
  if (a.status === "allocated" && a.allocated_at) {
    const late = Date.now() - Date.parse(a.allocated_at) > 2 * DAY;
    return `<div class="small">With <b>${esc(mentorName(a.mentor_id))}</b>, waiting for them to accept · <span class="${late ? "chip warn" : "muted"}">${waited(a.allocated_at)}</span></div>`;
  }
  if (a.status === "call_offered") {
    const since = a.mentor_replied_at || a.updated_at, late = Date.now() - Date.parse(since) > 3 * DAY;
    return `<div class="small">Accepted by <b>${esc(mentorName(a.mentor_id))}</b>. Waiting for ${esc(first(a.first_name) || "them")} to book · <span class="${late ? "chip warn" : "muted"}">${waited(since)}</span>${b ? ` <span class="chip">paying now</span>` : ""}</div>`;
  }
  if (a.status === "call_booked") return `<div class="small">With <b>${esc(mentorName(a.mentor_id))}</b>. ${b ? `Call <b>${callTime(b.starts_at, STATE.mentors.find((m) => m.id === a.mentor_id)?.tz)}</b>` : "Call booked"} · €150 paid</div>`
    + (b && (a.mentor_id === STATE.me.id || STATE.me.admin) && Date.now() > Date.parse(b.starts_at) - 15 * 60000 && Date.now() < Date.parse(b.ends_at) + 3600000 ? `<button class="btn pri" data-start="${b.id}">▶ Start call</button>` : "")
    + (b?.transcript_ready_at ? `<button class="btn sm" data-transcript="${b.id}">Read the transcript</button>` : b?.room_opened_at && Date.now() > Date.parse(b.ends_at) ? `<div class="small muted">Transcript on its way (usually within the hour).</div>` : "");
  if (a.mentor_id) return `<div class="small">With <b>${esc(mentorName(a.mentor_id))}</b>.</div>`;
  return "";
}

function card(a, admin) {
  const warn = a.status === "applied" || (a.status === "allocated" && a.allocated_at && Date.now() - Date.parse(a.allocated_at) > 2 * DAY);
  const head = `<div class="row between" style="align-items:flex-start;gap:8px">
      <div><b style="font-size:15px">${esc(nameOf(a))}</b>
        <div class="small muted">${esc(COUNTRY(a.country))}${a.tz ? ` · ${esc(a.tz.replace(/_/g, " "))} · ${nowIn(a.tz)} there now` : ""}</div></div>
      <span class="chip ${warn ? "warn" : a.status === "call_booked" || a.status === "accepted" ? "good" : "acc"}">${a.enrolled_at ? "Enrolled" : STATUS_LABEL[a.status] || a.status}</span></div>`;
  let act = stageLine(a);
  if (a.status === "applied" && a.mentor_reply_note) act += `<div class="small" style="background:var(--warn-soft);color:var(--warn);border-radius:6px;padding:6px 9px">Couldn't take them: ${esc(a.mentor_reply_note)}</div>`;
  if (admin && a.status === "applied") {
    act += `<div class="stack" style="gap:6px"><select class="in" data-pick="${a.id}">${mentorOptions(a)}</select>
      <div class="row"><button class="btn adm" data-alloc="${a.id}">Allocate ›</button></div></div>`;
  }
  if (a.status === "allocated" && (admin || a.mentor_id === STATE.me.id)) act += answerBox(a, admin);
  if (admin && a.status === "allocated") act += `<details class="small"><summary class="muted" style="cursor:pointer">Change mentor</summary>
      <div class="stack" style="gap:6px;padding-top:6px"><select class="in" data-pick="${a.id}">${mentorOptions(a)}</select><div class="row"><button class="btn sm adm" data-alloc="${a.id}">Allocate ›</button><button class="btn sm ghost" data-status="${a.id}:applied">Back to "needs a mentor"</button></div></div></details>`;
  act += reportBox(a);
  const notes = admin ? `<label class="small muted" style="display:block">Office notes (only admins see these)
      <textarea class="in" data-note="${a.id}" rows="2" style="margin-top:4px;min-height:44px" placeholder="Anything to remember about ${esc(a.first_name || "them")}">${esc(a.office_notes || "")}</textarea></label>` : "";
  const end = admin && !["withdrawn", "declined", "accepted"].includes(a.status)
    ? `<div class="row" style="gap:12px"><button class="linkish small muted" data-status="${a.id}:withdrawn">They withdrew</button><button class="linkish small muted" data-status="${a.id}:declined">Decline</button></div>` : "";
  return `<div class="card pad stack" style="gap:9px">${head}${details(a, admin)}${act}${notes}${end}</div>`;
}

// ---------- admin board ----------
async function board(el) {
  const intro = "Everyone who pre-registers lands here, card saved and nothing charged. You allocate a mentor, the mentor accepts, then the mentee books and pays €150 in BirdBox Learn.";
  el.innerHTML = `<div class="page">${adminHead("New mentees", intro)}<div class="card empty small">Loading…</div></div>`;
  try { await load(true); } catch (e) { el.querySelector(".page").insertAdjacentHTML("beforeend", `<p class="chip bad">${esc(e.message)}</p>`); return; }
  if (!STATE.me.admin) { go("new"); return; }
  const live = STATE.applications.filter((a) => !["withdrawn", "declined"].includes(a.status));
  const out = STATE.applications.filter((a) => ["withdrawn", "declined"].includes(a.status));
  const zero = STATE.mentors.every((m) => !m.places);
  el.innerHTML = `<div class="page">${adminHead("New mentees", intro, `<button class="btn" id="ma-refresh">↻ Refresh</button>`)}
    <div class="row wrap" style="gap:8px;margin-bottom:14px">
      <span class="chip">${live.length} pre-registered</span>
      ${STATE.started ? `<span class="chip" title="Filled in the form but didn't save a card on the Stripe page">${STATE.started} started, card not saved</span>` : ""}
      ${zero ? `<span class="chip warn">Every mentor has 0 places set, so the form can't offer names yet. Each mentor sets places in Calendar &amp; availability.</span>` : ""}
    </div>
    ${(STATE.refunds || []).length ? `<div class="card pad stack" style="gap:8px;margin-bottom:14px;border-color:var(--warn)"><b>Refunds to approve</b>${STATE.refunds.map((r) => { const amt = /refund €150/.test(r.cancel_reason) ? "€150" : "€145";
      return `<div class="row between wrap" style="gap:8px;border-top:1px solid var(--rule);padding-top:8px"><div class="small"><b>${esc(r.mentee_name)}</b> · call was ${callTime(r.starts_at)} · ${esc(r.cancel_reason.split(" · ")[0])}<br><span class="muted">${esc(r.mentee_email || "")} · cancelled ${ago(r.cancelled_at)}</span></div><button class="btn adm sm" data-refund="${r.id}" data-amt="${amt}">Approve ${amt} refund</button></div>`; }).join("")}</div>` : ""}
    <div style="display:grid;grid-template-columns:repeat(${STAGES.length},minmax(250px,1fr));gap:14px;align-items:start;overflow-x:auto;padding-bottom:8px">${STAGES.map(([k, label]) => { const list = live.filter((a) => stageOf(a) === k); return `<div class="stack" style="gap:10px"><h2 class="sec" style="margin:0">${label} <span class="chip ${(k === "applied" || k === "allocated") && list.length ? "warn" : ""}">${list.length}</span></h2>${list.map((a) => card(a, true)).join("") || `<div class="card empty small">Nobody here</div>`}</div>`; }).join("")}</div>
    ${out.length ? `<details style="margin-top:20px"><summary class="small muted" style="cursor:pointer">Withdrawn or declined (${out.length})</summary><div class="stack" style="gap:8px;margin-top:10px">${out.map((a) => `<div class="card pad row between"><span><b>${esc(nameOf(a))}</b> <span class="small muted">${esc(a.email)} · ${STATUS_LABEL[a.status]}</span></span><button class="btn sm ghost" data-status="${a.id}:applied">Bring back</button></div>`).join("")}</div></details>` : ""}
    <h2 class="sec" style="margin-top:26px">Mentor places</h2>
    <div class="card"><table class="tbl" style="width:100%;font-size:13px;border-collapse:collapse">${STATE.mentors.map((m) => `<tr style="border-top:1px solid var(--rule)"><td style="padding:7px 12px">${esc(m.name)}</td><td class="muted">€${m.price} a week</td><td>${m.taken} allocated</td><td>${m.places} places set</td><td><b>${m.placesLeft}</b> left</td></tr>`).join("")}</table></div>
  </div>`;
  wire(el, () => board(el));
}

// ---------- a mentor's own new mentees ----------
async function mine(el) {
  el.innerHTML = `<div class="page"><div class="ph"><div><h1>New mentees</h1><p>People allocated to you for BirdBox Mentorship, starting 4 January 2027.</p></div></div><div class="card empty small">Loading…</div></div>`;
  try { await load(true); } catch (e) { el.querySelector(".page").insertAdjacentHTML("beforeend", `<p class="chip bad">${esc(e.message)}</p>`); return; }
  const list = STATE.applications.filter((a) => a.mentor_id === STATE.me.id && !["withdrawn", "declined"].includes(a.status));
  const waiting = list.filter((a) => a.status === "allocated").length;
  el.innerHTML = `<div class="page"><div class="ph"><div><h1>New mentees</h1><p>People allocated to you for BirdBox Mentorship, starting 4 January 2027. ${waiting ? `<b>${waiting} waiting for you to accept.</b> ` : ""}Accept once you have at least ${STATE.minOpen || 3} open discovery-call times in the next 2 weeks; they then book and pay in BirdBox Learn.</p></div></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr));align-items:start">${list.map((a) => card(a, false)).join("") || `<div class="card empty small">Nobody allocated to you yet.</div>`}</div></div>`;
  wire(el, () => mine(el));
}

function wire(el, redraw) {
  el.querySelector("#ma-refresh")?.addEventListener("click", redraw);
  el.querySelectorAll("[data-start]").forEach((b) => b.onclick = () => window.startCall(b.dataset.start));
  el.querySelectorAll("[data-refund]").forEach((b) => b.onclick = async () => {
    if (!confirm(`Refund ${b.dataset.amt} to their card now? This can't be undone.`)) return;
    b.disabled = true;
    try { await api("POST", { action: "approve_refund", booking_id: b.dataset.refund }); toast(`${b.dataset.amt} refunded. They've been emailed.`); redraw(); }
    catch (e) { b.disabled = false; toast(e.message); }
  });
  el.querySelectorAll("[data-transcript]").forEach((b) => b.onclick = () => showTranscript(b.dataset.transcript));
  el.querySelectorAll("[data-draft]").forEach((b) => b.onclick = () => { if (b.dataset.replace && !confirm("Replace what you've written so far with a draft from the transcript?")) return; b.disabled = true; draftReport(b.dataset.draft); });
  el.querySelectorAll("[data-report]").forEach((b) => b.onclick = () => reportDialog(b.dataset.report));
  el.querySelectorAll("[data-byhand]").forEach((b) => b.onclick = () => writeByHand(b.dataset.byhand));
  el.querySelectorAll("[data-alloc]").forEach((b) => b.onclick = () => {
    const id = b.dataset.alloc, sel = b.closest(".card").querySelector(`[data-pick="${id}"]`);
    allocateDialog(id, sel.value, redraw);
  });
  el.querySelectorAll("[data-accept]").forEach((b) => b.onclick = async () => {
    const a = STATE.applications.find((x) => x.id === b.dataset.accept);
    if (!confirm(`Accept ${nameOf(a)}? They'll be emailed straight away to book their discovery call with ${mentorName(a.mentor_id)}.`)) return;
    b.disabled = true;
    try { await api("POST", { action: "accept", id: a.id }); toast(`${first(a.first_name)} is emailed to book their call.`); redraw(); }
    catch (e) { b.disabled = false; toast(e.message); }
  });
  el.querySelectorAll("[data-cant]").forEach((b) => b.onclick = async () => {
    const a = STATE.applications.find((x) => x.id === b.dataset.cant);
    const reason = prompt(`Why can't ${mentorName(a.mentor_id)} take ${nameOf(a)}? (Only the office sees this. Nothing is sent to ${first(a.first_name)}.)`);
    if (reason == null) return;
    try { await api("POST", { action: "cant_take", id: a.id, reason }); toast("Done. They're back with the office to find another mentor."); redraw(); }
    catch (e) { toast(e.message); }
  });
  el.querySelectorAll("[data-note]").forEach((t) => {
    let last = t.value;
    t.onblur = async () => { if (t.value === last) return; try { await api("POST", { action: "note", id: t.dataset.note, office_notes: t.value }); last = t.value; const a = STATE.applications.find((x) => x.id === t.dataset.note); if (a) a.office_notes = t.value; toast("Note saved"); } catch (e) { toast(e.message); } };
  });
  el.querySelectorAll("[data-status]").forEach((b) => b.onclick = async () => {
    const [id, to] = b.dataset.status.split(":"), a = STATE.applications.find((x) => x.id === id);
    const ask = { withdrawn: `Mark ${nameOf(a)} as withdrawn? Nothing is sent to them.`, declined: `Decline ${nameOf(a)}? Nothing is sent to them; email them yourself if needed.`, applied: `Move ${nameOf(a)} back to "needs a mentor"? Nothing is sent.` }[to];
    if (!confirm(ask)) return;
    try { await api("POST", { action: "set_status", id, status: to }); toast("Done"); redraw(); } catch (e) { toast(e.message); }
  });
}

async function allocateDialog(id, mentorId, done) {
  const a = STATE.applications.find((x) => x.id === id), m = STATE.mentors.find((x) => x.id === mentorId);
  let prev;
  try { prev = await api("POST", { action: "preview_allocate", id, mentor_id: mentorId }); } catch (e) { toast(e.message); return; }
  const x = prev.email, min = prev.minOpen || 3;
  const d = document.createElement("div"); d.className = "pal-bg"; d.style.alignItems = "flex-start";
  d.innerHTML = `<div class="pal" style="width:min(640px,94vw);padding:18px;display:flex;flex-direction:column;gap:12px;max-height:88vh;overflow-y:auto">
    <div class="row between"><b style="font-size:17px">Allocate ${esc(nameOf(a))} to ${esc(m.name)}</b><button class="btn ghost sm" data-x>✕</button></div>
    <p class="small muted" style="margin:0">${esc(first(m.name))} is asked to accept first. ${esc(first(a.first_name) || "The mentee")} hears nothing until they do. Nothing is charged.</p>
    ${m.placesLeft <= 0 ? `<p class="chip warn" style="white-space:normal">${esc(first(m.name))} has no places left (${m.places} set). You can still allocate.</p>` : ""}
    ${prev.open != null && prev.open < min ? `<p class="chip warn" style="white-space:normal">${esc(first(m.name))} has ${prev.open} open discovery-call time${prev.open === 1 ? "" : "s"} in the next 2 weeks, so they'll need to add availability before they can accept.</p>` : ""}
    <div class="card"><div class="pad" style="padding:10px 14px;border-bottom:1px solid var(--rule)">
      <label style="display:flex;gap:8px;align-items:center;justify-content:flex-start;cursor:pointer"><input type="checkbox" id="em-mentor" style="width:auto;flex:none;margin:0" checked ${x.to ? "" : "disabled"}> <b>Email ${esc(first(m.name))}</b></label>
      <div class="small muted">To ${esc(x.to || "no email on file")} · ${esc(x.subject)}</div></div>
      <div class="pad small" style="line-height:1.55;max-height:320px;overflow-y:auto">${pre(x.text)}</div></div>
    <div class="row" style="justify-content:flex-end"><button class="btn" data-x>Cancel</button><button class="btn adm" id="al-go">Allocate</button></div></div>`;
  document.body.append(d);
  d.querySelectorAll("[data-x]").forEach((b) => b.onclick = () => d.remove());
  d.onclick = (e) => { if (e.target === d) d.remove(); };
  d.querySelector("#al-go").onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = "Allocating…";
    try {
      const r = await api("POST", { action: "allocate", id, mentor_id: mentorId, email_mentor: d.querySelector("#em-mentor").checked });
      d.remove();
      toast(`Allocated to ${first(m.name)}.${r.sent ? ` ${first(m.name)} is emailed to accept.` : " No email sent."}`);
      done();
    } catch (err) { e.target.disabled = false; e.target.textContent = "Allocate"; toast(err.message); }
  };
}

// ---------- the Discovery Report ----------
const REPORT_HELP = { where_you_are: "Where you are now", what_you_want: "What you want from mentorship", strengths: "Your strengths (one per line)", focus_areas: "Your three focus areas (one per line: Title: why)", first_steps: "First steps (one per line)", starting_topics: "Where we'll start: topics (one per line)" };
function reportBox(a) {
  const r = STATE.reports?.[a.id], b = a.booking_id ? STATE.bookings?.[a.booking_id] : null;
  const canAct = STATE.me.admin || a.mentor_id === STATE.me.id;
  if (!["call_booked", "accepted", "declined"].includes(a.status) || !canAct) return "";
  if (r?.status === "sent") return `<div class="small" style="border-top:1px solid var(--rule);padding-top:8px"><b>Discovery Report sent</b> ${when(r.sent_at)} · ${r.outcome === "offer" ? (a.enrolled_at ? "enrolled" : "offered mentorship") : "not a fit"} <button class="linkish small" data-report="${a.id}">View</button></div>`;
  const top = `<div style="border-top:1px solid var(--rule);padding-top:8px">`;
  const byHand = `<button class="btn ghost sm" data-byhand="${a.id}">Write it by hand</button>`;
  // "drafting" that hasn't finished in 10 minutes has died (timeout): let them try again
  const stuck = r?.status === "drafting" && Date.now() - Date.parse(r.updated_at || 0) > 10 * 60000;
  if (r?.status === "drafting" && !stuck) { setTimeout(() => { if (location.hash.includes("allocate") || location.hash.includes("new")) route(); }, 15000); return `<div class="small muted" style="border-top:1px solid var(--rule);padding-top:8px">Drafting the Discovery Report from the transcript… (a minute or two)</div>`; }
  if (r?.status === "draft") return `${top}<div class="row" style="gap:8px;justify-content:flex-start"><button class="btn pri sm" data-report="${a.id}">Edit and send the Discovery Report</button>${!r.draft && b?.transcript_ready_at ? `<button class="btn sm" data-draft="${a.id}" data-replace="1">Draft it from the transcript</button>` : ""}</div></div>`;
  const failed = r?.status === "failed" || stuck;
  const failMsg = failed ? `<div class="small" style="color:var(--bad)">${esc(stuck ? "The draft didn't finish." : (r.error || "The draft failed."))}</div>` : "";
  if (!b?.transcript_ready_at) {
    // no transcript: once the call time is over, the mentor can still write it from their notes
    const over = b && Date.parse(b.ends_at) < Date.now();
    if (!over && !failed) return "";
    return `${top}${failMsg}<div class="small muted" style="margin-bottom:6px">No transcript has come through yet (it usually arrives within an hour of the call). You can write the report from your notes.</div>${byHand}</div>`;
  }
  return `${top}${failMsg}<div class="row" style="gap:8px;justify-content:flex-start"><button class="btn sm" data-draft="${a.id}">${failed ? "Try drafting again" : "Draft the Discovery Report"}</button>${byHand}</div></div>`;
}
async function draftReport(appId) {
  if (LOCAL) { MK.reports[appId] = { status: "draft", body: { where_you_are: "You lead a busy 6am class and want your feedback to change how people move.", what_you_want: "To feel confident coaching a team by spring.", strengths: ["Members trust you", "You notice faults quickly"], focus_areas: [{ title: "Fewer, better cues", why: "You said you talk through every rep." }, { title: "Leading your coaches", why: "You've just become head coach." }, { title: "Class flow", why: "Warm-ups run over." }], first_steps: ["Film one class this week"], starting_topics: ["Cueing", "Running a group class"] } }; route(); return; }
  const { data: { session } } = await window.MENTOR_DB.auth.getSession();
  await fetch("/.netlify/functions/mentor-report-background", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token }, body: JSON.stringify({ application_id: appId }) });
  toast("Drafting the report. It takes a minute or two."); setTimeout(() => route(), 1500);
}
async function writeByHand(appId) {
  try {
    const rep = LOCAL ? (MK.reports[appId] = { status: "draft", body: {} }) : (await api("POST", { action: "write_by_hand", id: appId })).report;
    (STATE.reports ||= {})[appId] = rep;
    route(); reportDialog(appId);
  } catch (e) { toast(e.message); }
}
function reportDialog(appId) {
  const a = STATE.applications.find((x) => x.id === appId), r = STATE.reports?.[appId]; if (!r) return;
  const sent = r.status === "sent", body = r.body || {};
  const lines = (v) => (v || []).join("\n");
  const val = { where_you_are: body.where_you_are || "", what_you_want: body.what_you_want || "", strengths: lines(body.strengths), focus_areas: (body.focus_areas || []).map((f) => `${f.title}: ${f.why}`).join("\n"), first_steps: lines(body.first_steps), starting_topics: lines(body.starting_topics) };
  const d = document.createElement("div"); d.className = "pal-bg"; d.style.alignItems = "flex-start";
  d.innerHTML = `<div class="pal" style="width:min(820px,94vw);padding:18px;display:flex;flex-direction:column;gap:10px;max-height:90vh;overflow-y:auto">
    <div class="row between"><b style="font-size:17px">Discovery Report: ${esc(nameOf(a))}</b><button class="btn ghost sm" data-x>✕</button></div>
    <p class="small muted" style="margin:0">${sent ? "Sent. This is what they see in their portfolio." : (r.draft ? "Drafted from the call transcript. Check every line: it" : "Write each part. It") + " goes to " + esc(first(a.first_name) || "them") + " as written."}</p>
    ${Object.entries(REPORT_HELP).map(([k, label]) => `<label class="small"><b>${label}</b><textarea class="in" data-f="${k}" rows="${["where_you_are", "what_you_want", "focus_areas"].includes(k) ? 4 : 3}" ${sent ? "readonly" : ""} style="margin-top:4px">${esc(val[k])}</textarea></label>`).join("")}
    ${sent ? "" : `<div class="stack" style="gap:6px;border-top:1px solid var(--rule);padding-top:10px">
      <label class="row" style="gap:8px;justify-content:flex-start"><input type="radio" name="rp-out" value="offer" checked style="width:auto"> <span><b>Offer mentorship</b>: they can confirm in BirdBox Learn (first payment 4 January)</span></label>
      <label class="row" style="gap:8px;justify-content:flex-start"><input type="radio" name="rp-out" value="not_a_fit" style="width:auto"> <span><b>Not a fit</b>: send the report, no offer (the office is told)</span></label></div>
    <div class="row" style="justify-content:flex-end"><button class="btn" id="rp-save">Save draft</button><button class="btn pri" id="rp-send">Send to ${esc(first(a.first_name) || "them")}</button></div>`}
    <div id="rp-msg" class="small"></div></div>`;
  document.body.append(d);
  d.querySelectorAll("[data-x]").forEach((x) => x.onclick = () => d.remove());
  if (sent) return;
  const read = () => { const g = (k) => d.querySelector(`[data-f="${k}"]`).value; const ls = (k) => g(k).split("\n").map((x) => x.trim()).filter(Boolean);
    return { where_you_are: g("where_you_are"), what_you_want: g("what_you_want"), strengths: ls("strengths"), first_steps: ls("first_steps"), starting_topics: ls("starting_topics"),
      focus_areas: ls("focus_areas").map((l) => { const i = l.indexOf(":"); return i > 0 ? { title: l.slice(0, i).trim(), why: l.slice(i + 1).trim() } : { title: l, why: "" }; }) }; };
  const msg = d.querySelector("#rp-msg");
  d.querySelector("#rp-save").onclick = async () => { try { if (LOCAL) MK.reports[appId].body = read(); else await api("POST", { action: "save_report", id: appId, report: read() }); msg.textContent = "Saved."; } catch (e) { msg.textContent = e.message; } };
  d.querySelector("#rp-send").onclick = async (e) => {
    const outcome = d.querySelector('input[name="rp-out"]:checked').value;
    if (!confirm(outcome === "offer" ? `Send the report to ${nameOf(a)} and offer mentorship?` : `Send the report to ${nameOf(a)} with no offer?`)) return;
    e.target.disabled = true;
    try { if (LOCAL) { Object.assign(MK.reports[appId], { status: "sent", outcome, sent_at: new Date().toISOString(), body: read() }); MK.apps.find((x) => x.id === appId).status = outcome === "offer" ? "accepted" : "declined"; } else await api("POST", { action: "send_report", id: appId, report: read(), outcome });
      d.remove(); toast(`Report sent to ${first(a.first_name) || "them"}.`); route(); }
    catch (err) { e.target.disabled = false; msg.textContent = err.message; }
  };
}

async function showTranscript(bookingId) {
  let t;
  try {
    if (LOCAL) t = { mentee: "Ana Silva", language: "en", transcript: "**Nathan:** Thanks for joining, Ana.\n\n**Ana:** Thanks for having me." };
    else {
      const { data: { session } } = await window.MENTOR_DB.auth.getSession();
      const res = await fetch("/.netlify/functions/mentor-applications?transcript=" + encodeURIComponent(bookingId), { headers: { Authorization: "Bearer " + session.access_token } });
      t = await res.json(); if (!res.ok) throw new Error(t.error || "Couldn't load it.");
    }
  } catch (e) { toast(e.message); return; }
  const d = document.createElement("div"); d.className = "pal-bg"; d.style.alignItems = "flex-start";
  d.innerHTML = `<div class="pal" style="width:min(820px,94vw);padding:18px;display:flex;flex-direction:column;gap:12px;max-height:88vh">
    <div class="row between"><b style="font-size:17px">Discovery call transcript: ${esc(t.mentee)}</b><div class="row"><button class="btn sm" id="tr-copy">Copy</button><button class="btn ghost sm" data-x>✕</button></div></div>
    <div class="small muted">Only the text is kept. Use it to write their Discovery Report.</div>
    <div class="card pad" style="overflow-y:auto;font-size:14px;line-height:1.6">${pre(t.transcript || "Not ready yet.")}</div></div>`;
  document.body.append(d);
  d.querySelectorAll("[data-x]").forEach((x) => x.onclick = () => d.remove());
  d.onclick = (e) => { if (e.target === d) d.remove(); };
  d.querySelector("#tr-copy").onclick = () => navigator.clipboard.writeText(t.transcript || "").then(() => toast("Copied"));
}

ROUTES["a-allocate"] = board;
ROUTES["new"] = mine;
// Fill the nav badge as soon as the portal opens.
window.addEventListener("mentor-ready", () => { load().catch(() => {}); });
if (LOCAL) load().catch(() => {});
