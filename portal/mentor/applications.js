// portal/mentor/applications.js
//
// New mentees, on real data (Nathan, 2 Dec 2026): BirdBox Mentorship
// pre-registrations from /mentorship/apply/. Replaces the example board
// from intake.js. Talks only to /.netlify/functions/mentor-applications.
//
// Admins (Nathan, Michaela): everyone, allocate a mentor, office notes,
// withdraw / decline. Anyone else: only the people allocated to them.
// On localhost it uses a pretend store so it can be tried safely.

const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const STAGES = [
  ["applied", "Needs a mentor"],
  ["allocated", "Mentor allocated · call times next"],
  ["call", "Discovery call offered or booked"],
  ["accepted", "Enrolled for January"],
];
const stageOf = (a) => (a.status === "call_offered" || a.status === "call_booked") ? "call" : a.status;
const STATUS_LABEL = { applied: "Needs a mentor", allocated: "Mentor allocated", call_offered: "Call times offered", call_booked: "Call booked", accepted: "Enrolled", declined: "Declined", withdrawn: "Withdrawn" };

let STATE = null;   // { me, applications, mentors, started }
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

// pretend store for localhost
const MK = {
  mentors: [
    { id: "nat", name: "Nathan Bird", email: "nathan@example.com", price: 85, founder: true, tz: "Europe/Paris", places: 6, taken: 1, placesLeft: 5 },
    { id: "mic", name: "Michaela Dotterweich", email: "michaela@example.com", price: 70, tz: "Europe/Berlin", places: 4, taken: 0, placesLeft: 4 },
    { id: "bar", name: "Barney Linssen", email: "barney@example.com", price: 70, tz: "Europe/Madrid", places: 0, taken: 0, placesLeft: 0 },
    { id: "dan", name: "Dane Leavy", email: "dane@example.com", price: 70, tz: "America/New_York", places: 3, taken: 0, placesLeft: 3 },
  ],
  apps: [
    { id: "a1", email: "rachel@example.com", first_name: "Rachel", last_name: "Kim", phone: "+1 6175550101", country: "US", tz: "America/New_York", status: "applied", preferred_mentor: "dan", mentor_id: null, created_at: "2026-12-01T18:20:00Z",
      answers: { role: "Head coach", years: "3–5", gym: "Harbor CrossFit, Boston", help: ["Leading a coaching team", "Feedback and cueing"], why: "I've just become head coach and want to lead my team better without losing my own coaching.", quals: "CF-L2, TCC Level 1", times: ["Weekday lunchtimes"], heard: "Instagram" }, office_notes: "" },
    { id: "a2", email: "jonas@example.com", first_name: "Jonas", last_name: "Berg", phone: "+47 41234567", country: "NO", tz: "Europe/Oslo", status: "applied", preferred_mentor: null, mentor_id: null, created_at: "2026-12-02T07:05:00Z", business_name: "Nordic Strength AS", vat_number: "NO999999999", vat_checked: "unchecked",
      answers: { role: "Gym owner", years: "6–10", gym: "Nordic Strength, Oslo", help: ["Gymnastics", "Running my gym", "Member retention"], why: "Coaching handstands and muscle-ups to masters athletes, and keeping them.", quals: "TGC Level 1", times: ["Weekend mornings"], heard: "A friend" }, office_notes: "" },
    { id: "a3", email: "lena@example.com", first_name: "Lena", last_name: "Fischer", phone: "+49 15123456789", country: "DE", tz: "Europe/Berlin", status: "allocated", preferred_mentor: "mic", mentor_id: "nat", created_at: "2026-11-30T10:00:00Z",
      answers: { role: "Class coach", years: "1–2", gym: "Box Süd, Munich", help: ["Feedback and cueing", "Confidence"], why: "I want to give feedback that actually changes how people move.", times: ["Evenings"], heard: "TCC Level 1" }, office_notes: "Asked about paying monthly." },
  ],
};
async function mock(method, b = {}) {
  await new Promise((r) => setTimeout(r, 150));
  const fix = () => MK.mentors.forEach((m) => { m.taken = MK.apps.filter((a) => a.mentor_id === m.id && !["withdrawn", "declined"].includes(a.status)).length; m.placesLeft = Math.max(0, m.places - m.taken); });
  if (method === "GET") { fix(); return { me: { id: "nat", name: "Nathan Bird (local test)", admin: true }, applications: JSON.parse(JSON.stringify(MK.apps)), mentors: JSON.parse(JSON.stringify(MK.mentors)), started: 1 }; }
  const a = MK.apps.find((x) => x.id === b.id); if (!a) throw new Error("Application not found.");
  const m = MK.mentors.find((x) => x.id === b.mentor_id);
  if (b.action === "preview_allocate") return { emails: {
    mentee: { to: a.email, subject: `Meet your BirdBox mentor: ${m.name}`, text: `Hi ${a.first_name},\n\nGood news: your mentor for BirdBox Mentorship is ${m.name}.\n\n${m.name.split(" ")[0]} will offer you times for your discovery call (60 to 90 minutes) and we'll email you when they're ready to pick from. The €150 fee is only taken once your call is booked.\n\nYour mentorship starts on Monday 4 January 2027. You can see each step in your BirdBox account: (link)\n\nAny questions, just reply to this email.\n\nBirdBox Coaching` },
    mentor: { to: m.email, subject: `New mentee: ${a.first_name} ${a.last_name}`, text: `Hi ${m.name.split(" ")[0]},\n\n${a.first_name} ${a.last_name} is your new BirdBox Mentorship mentee, starting Monday 4 January 2027.\n\n(their answers)\n\nNext: you'll offer them times for their discovery call from the mentor portal. We'll let you know when that's open.\n\nBirdBox Coaching` } } };
  if (b.action === "allocate") { a.mentor_id = m.id; a.status = "allocated"; return { ok: true, sent: { mentee: !!b.email_mentee, mentor: !!b.email_mentor } }; }
  if (b.action === "note") { a.office_notes = b.office_notes; return { ok: true }; }
  if (b.action === "set_status") { a.status = b.status; if (b.status === "applied") a.mentor_id = null; return { ok: true }; }
  throw new Error("Unknown action.");
}

// ---------- helpers ----------
const COUNTRY = (() => { try { const d = new Intl.DisplayNames(["en-GB"], { type: "region" }); return (c) => (c ? d.of(c) : "") || c || ""; } catch { return (c) => c || ""; } })();
const nowIn = (tz) => { try { return new Date().toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }); } catch { return ""; } };
const when = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const ago = (iso) => { const d = Math.floor((Date.now() - Date.parse(iso)) / 86400000); return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`; };
const nameOf = (a) => `${a.first_name || ""} ${a.last_name || ""}`.trim() || a.email;
const mentorName = (id) => STATE.mentors.find((m) => m.id === id)?.name || "someone not on the mentor team";
const pre = (t) => `<pre style="white-space:pre-wrap;font:inherit;margin:0">${esc(t)}</pre>`;

function badge() {
  const el = document.getElementById("ct-alloc"); if (!el || !STATE) return;
  const n = STATE.me.admin ? STATE.applications.filter((a) => a.status === "applied").length : 0;
  el.textContent = n || ""; el.classList.toggle("hidden", !n);
  const nn = document.getElementById("ct-new");
  if (nn) { const k = STATE.me.admin ? 0 : STATE.applications.filter((a) => a.status === "allocated").length; nn.textContent = k || ""; nn.classList.toggle("hidden", !k); }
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

function card(a, admin) {
  const head = `<div class="row between" style="align-items:flex-start;gap:8px">
      <div><b style="font-size:15px">${esc(nameOf(a))}</b>
        <div class="small muted">${esc(COUNTRY(a.country))}${a.tz ? ` · ${esc(a.tz.replace(/_/g, " "))} · ${nowIn(a.tz)} there now` : ""}</div></div>
      <span class="chip ${a.status === "applied" ? "warn" : a.status === "accepted" ? "good" : "acc"}">${STATUS_LABEL[a.status] || a.status}</span></div>`;
  let act = "";
  if (admin && a.status === "applied") {
    act = `<div class="stack" style="gap:6px"><select class="in" data-pick="${a.id}">${mentorOptions(a)}</select>
      <div class="row"><button class="btn adm" data-alloc="${a.id}">Allocate ›</button></div></div>`;
  } else if (a.mentor_id) {
    act = `<div class="small">With <b>${esc(mentorName(a.mentor_id))}</b>.${a.status === "allocated" ? " Next: they offer discovery call times." : ""}</div>`;
    if (admin && a.status === "allocated") act += `<details class="small"><summary class="muted" style="cursor:pointer">Change mentor</summary>
      <div class="stack" style="gap:6px;padding-top:6px"><select class="in" data-pick="${a.id}">${mentorOptions(a)}</select><div class="row"><button class="btn sm adm" data-alloc="${a.id}">Allocate ›</button><button class="btn sm ghost" data-status="${a.id}:applied">Back to "needs a mentor"</button></div></div></details>`;
  }
  const notes = admin ? `<label class="small muted" style="display:block">Office notes (only admins see these)
      <textarea class="in" data-note="${a.id}" rows="2" style="margin-top:4px;min-height:44px" placeholder="Anything to remember about ${esc(a.first_name || "them")}">${esc(a.office_notes || "")}</textarea></label>` : "";
  const end = admin && !["withdrawn", "declined", "accepted"].includes(a.status)
    ? `<div class="row" style="gap:12px"><button class="linkish small muted" data-status="${a.id}:withdrawn">They withdrew</button><button class="linkish small muted" data-status="${a.id}:declined">Decline</button></div>` : "";
  return `<div class="card pad stack" style="gap:9px">${head}${details(a, admin)}${act}${notes}${end}</div>`;
}

// ---------- admin board ----------
async function board(el) {
  el.innerHTML = `<div class="page">${adminHead("New mentees", "Everyone who pre-registers for BirdBox Mentorship lands here, card saved and nothing charged. Allocate a mentor; they then offer discovery call times.")}<div class="card empty small">Loading…</div></div>`;
  try { await load(true); } catch (e) { el.querySelector(".page").insertAdjacentHTML("beforeend", `<p class="chip bad">${esc(e.message)}</p>`); return; }
  if (!STATE.me.admin) { go("new"); return; }
  const live = STATE.applications.filter((a) => !["withdrawn", "declined"].includes(a.status));
  const out = STATE.applications.filter((a) => ["withdrawn", "declined"].includes(a.status));
  const zero = STATE.mentors.every((m) => !m.places);
  el.innerHTML = `<div class="page">${adminHead("New mentees", "Everyone who pre-registers for BirdBox Mentorship lands here, card saved and nothing charged. Allocate a mentor; they then offer discovery call times.", `<button class="btn" id="ma-refresh">↻ Refresh</button>`)}
    <div class="row wrap" style="gap:8px;margin-bottom:14px">
      <span class="chip">${live.length} pre-registered</span>
      ${STATE.started ? `<span class="chip" title="Filled in the form but didn't save a card on the Stripe page">${STATE.started} started, card not saved</span>` : ""}
      ${zero ? `<span class="chip warn">Every mentor has 0 places set, so the form can't offer names yet. Each mentor sets places in Calendar &amp; availability.</span>` : ""}
    </div>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr));align-items:start">${STAGES.map(([k, label]) => { const list = live.filter((a) => stageOf(a) === k); return `<div class="stack" style="gap:10px"><h2 class="sec" style="margin:0">${label} <span class="chip ${k === "applied" && list.length ? "warn" : ""}">${list.length}</span></h2>${list.map((a) => card(a, true)).join("") || `<div class="card empty small">Nobody here</div>`}</div>`; }).join("")}</div>
    ${out.length ? `<details style="margin-top:20px"><summary class="small muted" style="cursor:pointer">Withdrawn or declined (${out.length})</summary><div class="stack" style="gap:8px;margin-top:10px">${out.map((a) => `<div class="card pad row between"><span><b>${esc(nameOf(a))}</b> <span class="small muted">${esc(a.email)} · ${STATUS_LABEL[a.status]}</span></span><button class="btn sm ghost" data-status="${a.id}:applied">Bring back</button></div>`).join("")}</div></details>` : ""}
    <h2 class="sec" style="margin-top:26px">Mentor places</h2>
    <div class="card"><table class="tbl" style="width:100%;font-size:13px;border-collapse:collapse">${STATE.mentors.map((m) => `<tr style="border-top:1px solid var(--rule)"><td style="padding:7px 12px">${esc(m.name)}</td><td class="muted">€${m.price} a week</td><td>${m.taken} allocated</td><td>${m.places} places set</td><td><b>${m.placesLeft}</b> left</td></tr>`).join("")}</table></div>
  </div>`;
  wire(el);
}

// ---------- a mentor's own new mentees ----------
async function mine(el) {
  el.innerHTML = `<div class="page"><div class="ph"><div><h1>New mentees</h1><p>People allocated to you for BirdBox Mentorship, starting 4 January 2027.</p></div></div><div class="card empty small">Loading…</div></div>`;
  try { await load(true); } catch (e) { el.querySelector(".page").insertAdjacentHTML("beforeend", `<p class="chip bad">${esc(e.message)}</p>`); return; }
  const list = STATE.applications.filter((a) => STATE.me.admin ? a.mentor_id === STATE.me.id : true).filter((a) => !["withdrawn", "declined"].includes(a.status));
  el.innerHTML = `<div class="page"><div class="ph"><div><h1>New mentees</h1><p>People allocated to you for BirdBox Mentorship, starting 4 January 2027. Offering discovery call times comes next.</p></div></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr));align-items:start">${list.map((a) => card(a, false)).join("") || `<div class="card empty small">Nobody allocated to you yet.</div>`}</div></div>`;
}

function wire(el) {
  el.querySelector("#ma-refresh")?.addEventListener("click", () => board(el));
  el.querySelectorAll("[data-alloc]").forEach((b) => b.onclick = () => {
    const id = b.dataset.alloc, sel = el.querySelector(`[data-pick="${id}"]`);
    allocateDialog(id, sel.value, () => board(el));
  });
  el.querySelectorAll("[data-note]").forEach((t) => {
    let last = t.value;
    t.onblur = async () => { if (t.value === last) return; try { await api("POST", { action: "note", id: t.dataset.note, office_notes: t.value }); last = t.value; const a = STATE.applications.find((x) => x.id === t.dataset.note); if (a) a.office_notes = t.value; toast("Note saved"); } catch (e) { toast(e.message); } };
  });
  el.querySelectorAll("[data-status]").forEach((b) => b.onclick = async () => {
    const [id, to] = b.dataset.status.split(":"), a = STATE.applications.find((x) => x.id === id);
    const ask = { withdrawn: `Mark ${nameOf(a)} as withdrawn? Nothing is sent to them.`, declined: `Decline ${nameOf(a)}? Nothing is sent to them; email them yourself if needed.`, applied: `Move ${nameOf(a)} back to "needs a mentor"? Nothing is sent.` }[to];
    if (!confirm(ask)) return;
    try { await api("POST", { action: "set_status", id, status: to }); toast("Done"); board(el); } catch (e) { toast(e.message); }
  });
}

async function allocateDialog(id, mentorId, done) {
  const a = STATE.applications.find((x) => x.id === id), m = STATE.mentors.find((x) => x.id === mentorId);
  let prev;
  try { prev = (await api("POST", { action: "preview_allocate", id, mentor_id: mentorId })).emails; } catch (e) { toast(e.message); return; }
  const d = document.createElement("div"); d.className = "pal-bg"; d.style.alignItems = "flex-start";
  const mail = (k, x) => `<div class="card"><div class="pad" style="padding:10px 14px;border-bottom:1px solid var(--rule)">
      <label style="display:flex;gap:8px;align-items:center;justify-content:flex-start;cursor:pointer"><input type="checkbox" id="em-${k}" style="width:auto;flex:none;margin:0" checked ${x.to ? "" : "disabled"}> <b>Email ${k === "mentee" ? esc(a.first_name || "them") : esc(m.name.split(" ")[0])}</b></label>
      <div class="small muted">To ${esc(x.to || "no email on file")} · ${esc(x.subject)}</div></div>
      <div class="pad small" style="line-height:1.55;max-height:300px;overflow-y:auto">${pre(x.text)}</div></div>`;
  d.innerHTML = `<div class="pal" style="width:min(820px,94vw);padding:18px;display:flex;flex-direction:column;gap:12px;max-height:88vh;overflow-y:auto">
    <div class="row between"><b style="font-size:17px">Allocate ${esc(nameOf(a))} to ${esc(m.name)}</b><button class="btn ghost sm" data-x>✕</button></div>
    ${m.placesLeft <= 0 ? `<p class="chip warn" style="white-space:normal">${esc(m.name.split(" ")[0])} has no places left (${m.places} set). You can still allocate.</p>` : ""}
    <p class="small muted" style="margin:0">Untick an email to skip it. Nothing is charged.</p>
    <div class="grid g2" style="gap:12px">${mail("mentee", prev.mentee)}${mail("mentor", prev.mentor)}</div>
    <div class="row" style="justify-content:flex-end"><button class="btn" data-x>Cancel</button><button class="btn adm" id="al-go">Allocate</button></div></div>`;
  document.body.append(d);
  d.querySelectorAll("[data-x]").forEach((b) => b.onclick = () => d.remove());
  d.onclick = (e) => { if (e.target === d) d.remove(); };
  d.querySelector("#al-go").onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = "Allocating…";
    try {
      const r = await api("POST", { action: "allocate", id, mentor_id: mentorId, email_mentee: d.querySelector("#em-mentee").checked, email_mentor: d.querySelector("#em-mentor").checked });
      d.remove();
      const s = [r.sent?.mentee && (a.first_name || "mentee"), r.sent?.mentor && m.name.split(" ")[0]].filter(Boolean);
      toast(`${a.first_name || "They"} ${a.first_name ? "is" : "are"} with ${m.name.split(" ")[0]}.${s.length ? " Emailed: " + s.join(" and ") + "." : " No emails sent."}`);
      done();
    } catch (err) { e.target.disabled = false; e.target.textContent = "Allocate"; toast(err.message); }
  };
}

ROUTES["a-allocate"] = board;
ROUTES["new"] = mine;
// Fill the nav badge as soon as the portal opens.
window.addEventListener("mentor-ready", () => { load().catch(() => {}); });
if (LOCAL) load().catch(() => {});
