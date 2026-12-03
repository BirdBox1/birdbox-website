// portal/mentor/media.js
//
// The real part of the Topic bank (Nathan, 3 Dec 2026): pick, assign, complete.
//
//  - Audio for a topic lives in the private "mentorship-media" bucket, one row
//    each in public.mentorship_media (sql/mentorship-media.sql).
//  - A mentor picks a real mentee (learn_mentorships), then assigns an audio,
//    or writes a task / reflection and assigns it. Each piece is a row in
//    public.mentorship_assignments (sql/mentorship-assignments.sql). A follow-on
//    piece points at the one it follows.
//  - The mentee does it on /learn/mentorship/ and marks it done; mentors see
//    assigned vs done here and on /portal/mentorship/.
//
// Loaded as a classic script before app.js, so app.js and topics.js can read
// MEDIA_ROWS / REAL_MENTEES and call mediaPanel()/fillMediaPanel().

const MEDIA_BUCKET = "mentorship-media";
let MEDIA_ROWS = [], REAL_MENTEES = [], ASSIGNED = [], MENTEE_PROFILES = new Map(), ACTIVITIES = [];
const DIR_PHOTOS = "https://yvdmazpxtpuvidlcifnq.supabase.co/storage/v1/object/public/directory/";
// a mentee's photo from their trainer directory profile, or their initials
function menteeAvatar(m, size) {
  const p = m && MENTEE_PROFILES.get(m.id); const n = menteeName(m) || "?";
  const u = p?.photo_path ? DIR_PHOTOS + p.photo_path.split("/").map(encodeURIComponent).join("/") : null;
  const st = `display:inline-grid;place-items:center;flex:none;width:${size}px;height:${size}px;border-radius:50%;overflow:hidden;background:var(--accent-soft);color:var(--accent);font-weight:700;font-size:${Math.round(size / 2.6)}px;vertical-align:middle`;
  return u ? `<span style="${st}" title="${esc(n)}"><img src="${esc(u)}" alt="" style="width:100%;height:100%;object-fit:cover"></span>`
           : `<span style="${st}" title="${esc(n)} has not added a photo yet">${esc(n.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase())}</span>`;
}
let assignTo = null; // learn_mentorships.id picked in the Topic bank

async function loadMediaRows() {
  const db = window.MENTOR_DB;
  if (!db || window.MENTOR_STAFF?.local) return;
  const [m, ms, as, ac] = await Promise.all([
    db.from("mentorship_media").select("*").order("created_at"),
    db.from("learn_mentorships").select("id, email, first_name, last_name, status, mentor_id, start_date").eq("status", "active").order("first_name"),
    db.from("mentorship_assignments").select("*").order("assigned_at"),
    db.from("mentorship_activities").select("*").order("created_at"),
  ]);
  ACTIVITIES = ac.data || [];
  if (m.error || ms.error || as.error) { console.error("mentorship data", m.error || ms.error || as.error); return; }
  MEDIA_ROWS = m.data || []; REAL_MENTEES = ms.data || []; ASSIGNED = as.data || [];
  const { data: ps } = await db.rpc("mentee_profiles");
  MENTEE_PROFILES = new Map((ps || []).map((p) => [p.mentorship_id, p]));
  if (assignTo && !REAL_MENTEES.some((x) => x.id === assignTo)) assignTo = null;
  if (!assignTo && REAL_MENTEES.length === 1) assignTo = REAL_MENTEES[0].id;
  // redraw the screens that use this data (Topic bank, and Today / My mentees in real.js)
  if (/^(topics|today|mentees)?$/.test((location.hash.slice(1) || "").split("/")[0])) route();
}
window.addEventListener("mentor-ready", () => { loadMediaRows(); });

const menteeName = (m) => m ? ([m.first_name, m.last_name].filter(Boolean).join(" ") || m.email) : "";
function realMediaFor(topic) {
  return [...new Set([...MEDIA_ROWS.filter((r) => r.topic === topic).map((r) => r.media),
    ...ACTIVITIES.filter((r) => r.topic === topic).map((r) => r.kind)])];
}
const mmss = (s) => s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "";

function menteePicker(id, extra) {
  return `<select class="in" id="${id}" ${extra || ""}><option value="">Choose a mentee…</option>${REAL_MENTEES.map((m) =>
    `<option value="${m.id}" ${m.id === assignTo ? "selected" : ""}>${esc(menteeName(m))}</option>`).join("")}</select>`;
}

// The block shown under an open topic (Nathan, 3 Dec 2026: make it simple).
//  1. Who is it for?  2. What do you want to give? A dropdown of the 8 types,
//     the ones with something saved first, the rest under "Not made yet".
//  3. Pick one: everything saved for that type side by side, so the coach can
//     compare them and choose. "Make a new one" sits underneath, closed.
const ALL_KINDS = ["Podcast", "Activity", "Reflection report", "Case study", "Observation check sheet", "Article", "Video lecture", "Slide lecture"];
const PICK = {}; // topic -> chosen type
const savedOf = (topic, kind) => [
  ...MEDIA_ROWS.filter((r) => r.topic === topic && r.media === kind).map((r) => ({ t: "audio", r })),
  ...ACTIVITIES.filter((x) => x.topic === topic && x.kind === kind).map((x) => ({ t: "act", r: x })),
];
const plural = (k) => { const w = k.toLowerCase(); return w.endsWith("y") ? w.slice(0, -1) + "ies" : w + "s"; };
const mmFirst = (m) => menteeName(m).split(" ")[0];

function mediaPanel(topic) {
  const given = ASSIGNED.filter((a) => a.topic === topic);
  const who = REAL_MENTEES.find((m) => m.id === assignTo);
  const ready = ALL_KINDS.filter((k) => savedOf(topic, k).length), missingK = ALL_KINDS.filter((k) => !ready.includes(k));
  if (!PICK[topic] || !ALL_KINDS.includes(PICK[topic])) PICK[topic] = ready[0] || "Activity";
  const kind = PICK[topic], items = savedOf(topic, kind);
  const gotFor = (it) => who && given.find((a) => a.mentorship_id === who.id && (it.t === "audio" ? a.media_id === it.r.id : a.activity_id === it.r.id));
  const step = (n, label) => `<div style="display:flex;gap:10px;align-items:center;margin-bottom:8px"><span style="width:24px;height:24px;border-radius:50%;background:var(--accent);color:#fff;display:grid;place-items:center;font-size:12px;font-weight:700;flex:none">${n}</span><b>${label}</b></div>`;

  const card = (it) => {
    const r = it.r, got = gotFor(it);
    const status = !who ? "" : got ? `<span class="chip ${got.completed_at ? "good" : "acc"}">${got.completed_at ? "Done by" : "Given to"} ${esc(mmFirst(who))}${got.completed_at ? "" : " · not done yet"}</span>` : `<span class="chip">Not given to ${esc(mmFirst(who))} yet</span>`;
    const others = given.filter((a) => (it.t === "audio" ? a.media_id === r.id : a.activity_id === r.id)).length;
    let body = "", facts = [];
    if (it.t === "audio") {
      facts = ["Audio", r.duration_s ? mmss(r.duration_s) + " min" : null];
      body = `<audio controls preload="none" controlslist="nodownload" oncontextmenu="return false" style="width:100%" data-path="${esc(r.path)}"></audio>`;
    } else {
      const st = r.steps || [];
      const follows = r.follows_media_id && MEDIA_ROWS.find((x) => x.id === r.follows_media_id);
      facts = [st.length + (st.length === 1 ? " step" : " steps"), st.some((s) => s.upload) ? "they upload a class clip" : "written only", follows ? "follows the " + follows.media.toLowerCase() : null];
      body = `${r.intro ? `<p class="small" style="margin:0 0 8px;line-height:1.5">${esc(r.intro.length > 220 ? r.intro.slice(0, 220) + "…" : r.intro)}</p>` : ""}
        <ol class="small muted" style="margin:0;padding-left:18px;line-height:1.6">${st.map((s) => `<li>${esc(s.title)}${s.upload ? " 🎬" : ""}</li>`).join("")}</ol>
        <textarea class="in mm-note" rows="2" style="height:auto;margin-top:10px" placeholder="Your note to ${who ? esc(mmFirst(who)) : "them"} at the top of their card (optional)"></textarea>`;
    }
    return `<div class="mm-card" data-t="${it.t}" data-id="${r.id}" style="background:var(--card);border:1px solid var(--rule);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px">
      <div><b style="font-size:15px">${esc(r.title)}</b><div class="small muted" style="margin-top:2px">${esc(facts.filter(Boolean).join(" · "))}</div></div>
      ${body}
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:auto">${status}${others && !got ? `<span class="small muted">used ${others}×</span>` : ""}</div>
      <div style="display:flex;gap:8px"><button class="btn pri mm-go" type="button" style="flex:1" ${who && !got ? "" : "disabled"}>${got ? "Already given" : who ? "Give to " + esc(mmFirst(who)) : "Choose a mentee first"}</button>
        ${it.t === "audio" ? '<button class="btn sm mm-del" type="button" title="Delete this audio">Remove</button>' : ""}</div></div>`;
  };

  const lectures = kind === "Video lecture" || kind === "Slide lecture";
  const maker = kind === "Podcast"
    ? `<div style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:center">
        <input class="in" id="mm-file" type="file" accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav,.mp3,.m4a,.wav">
        <input class="in" id="mm-title" placeholder="Title" value="${esc(topic)}">
        <button class="btn" id="mm-up" type="button">Upload audio</button></div>`
    : lectures ? `<div class="small muted">${kind}s can't be added here yet.</div>`
    : `<div style="display:grid;gap:8px">
        <input class="in" id="mm-ttitle" placeholder="Title, e.g. Write your stated philosophy">
        <textarea class="in" id="mm-instr" rows="3" style="height:auto" placeholder="What they need to do"></textarea>
        <div class="row" style="gap:12px"><button class="btn pri" id="mm-task" type="button" ${who ? "" : "disabled"}>${who ? "Give to " + esc(mmFirst(who)) : "Choose a mentee first"}</button>
        <label class="small"><input type="checkbox" id="mm-keep" checked> Also save it here to use again</label></div></div>`;

  return `<div id="mm-panel" style="grid-column:1/-1;margin-top:12px;display:grid;gap:22px">
    <div>${step(1, "Who is it for?")}
      <div class="row wrap" style="gap:8px;align-items:center;padding-left:34px">${who ? menteeAvatar(who, 32) : ""}${menteePicker("mm-who", 'style="width:auto"')}
      ${REAL_MENTEES.length ? "" : '<span class="small muted">No active mentees yet. Add them on the Mentorship page.</span>'}</div></div>

    <div>${step(2, "What do you want to give?")}
      <div style="padding-left:34px"><select class="in" id="mm-kindpick" style="width:auto;min-width:280px">
        ${ready.length ? `<optgroup label="Ready to use">${ready.map((k) => `<option value="${k}" ${k === kind ? "selected" : ""}>${k} · ${savedOf(topic, k).length} saved</option>`).join("")}</optgroup>` : ""}
        <optgroup label="Not made yet">${missingK.map((k) => `<option value="${k}" ${k === kind ? "selected" : ""}>${k}</option>`).join("")}</optgroup></select>
      <div class="small muted" style="margin-top:6px">${ready.length} of 8 made for this topic${ready.length ? ": " + ready.join(", ") : ""}</div></div></div>

    <div>${step(3, items.length > 1 ? `Pick one · ${items.length} ${esc(plural(kind))} to compare` : items.length ? "Check it and give it" : `No ${esc(kind.toLowerCase())} for this topic yet`)}
      <div style="padding-left:34px">
      ${items.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px">${items.map(card).join("")}</div>` : ""}
      <details ${items.length ? "" : "open"} style="margin-top:12px"><summary class="small" style="cursor:pointer;color:var(--accent);font-weight:600">＋ Make a new ${esc(kind.toLowerCase())}</summary><div style="margin-top:10px">${maker}</div></details>
      </div></div>

    ${given.length ? `<details><summary class="small muted" style="cursor:pointer"><b>Already given on this topic</b> · ${given.length}</summary><div style="margin-top:6px">
      ${given.map((a) => { const m = REAL_MENTEES.find((x) => x.id === a.mentorship_id);
        return `<div class="small" style="padding:4px 0;border-bottom:1px solid var(--rule2);display:flex;gap:8px;align-items:center">${menteeAvatar(m, 22)}<span><b>${esc(menteeName(m) || "Former mentee")}</b> · ${esc(a.kind)}: ${esc(a.title)} ·
          ${a.completed_at ? `<span style="color:var(--good)">Done ${new Date(a.completed_at).toLocaleDateString("en-GB")}</span>` : `<span class="muted">Given ${new Date(a.assigned_at).toLocaleDateString("en-GB")}, not done yet</span>`}</span></div>`; }).join("")}</div></details>` : ""}
    <div class="small" id="mm-msg"></div></div>`;
}

const audioLength = (file) => new Promise((res) => {
  const a = new Audio(); const u = URL.createObjectURL(file);
  a.preload = "metadata";
  a.onloadedmetadata = () => { URL.revokeObjectURL(u); res(Number.isFinite(a.duration) ? Math.round(a.duration) : null); };
  a.onerror = () => { URL.revokeObjectURL(u); res(null); };
  a.src = u;
});

async function assignPiece(topic, rec) {
  const db = window.MENTOR_DB;
  const prev = ASSIGNED.filter((a) => a.topic === topic && a.mentorship_id === assignTo).pop();
  const row = { mentorship_id: assignTo, topic, follows_id: rec.media_id ? null : (prev?.id || null),
    assigned_by: window.MENTOR_STAFF?.id || null, ...rec };
  const { data, error } = await db.from("mentorship_assignments").insert(row).select("*").single();
  if (error) return error;
  ASSIGNED.push(data); return null;
}

// Wires the block up after the page has drawn it.
async function fillMediaPanel(topic) {
  const box = document.getElementById("mm-panel"); if (!box) return;
  const db = window.MENTOR_DB;
  const msg = (t, bad) => { const m = document.getElementById("mm-msg"); if (m) { m.textContent = t; m.style.color = bad ? "var(--bad)" : "var(--good)"; } };
  if (!db || window.MENTOR_STAFF?.local) { msg("Needs a real sign-in (not available on localhost).", true); return; }

  document.getElementById("mm-who").onchange = (e) => { assignTo = e.target.value || null; route(); };
  for (const a of box.querySelectorAll("audio[data-path]")) {
    db.storage.from(MEDIA_BUCKET).createSignedUrl(a.dataset.path, 600).then(({ data }) => { if (data?.signedUrl) a.src = data.signedUrl; });
  }
  document.getElementById("mm-kindpick").onchange = (e) => { PICK[topic] = e.target.value; route(); };
  const who1 = () => mmFirst(REAL_MENTEES.find((m) => m.id === assignTo));
  for (const c of box.querySelectorAll(".mm-card")) {
    const id = c.dataset.id;
    if (c.dataset.t === "audio") {
      const r = MEDIA_ROWS.find((x) => x.id === id);
      c.querySelector(".mm-go").onclick = async () => {
        const err = await assignPiece(topic, { kind: r.media, title: r.title, media_id: r.id });
        if (err) { msg(err.message, true); return; }
        route(); toast(`Given to ${who1()}`);
      };
      c.querySelector(".mm-del").onclick = async () => {
        const n = ASSIGNED.filter((a) => a.media_id === id).length;
        if (!confirm(`Remove "${r.title}"?${n ? ` It is assigned to ${n} mentee${n > 1 ? "s" : ""}; they will no longer be able to play it.` : ""} This can't be undone.`)) return;
        const { error } = await db.from("mentorship_media").delete().eq("id", id);
        if (error) { msg(error.message, true); return; }
        await db.storage.from(MEDIA_BUCKET).remove([r.path]);
        MEDIA_ROWS = MEDIA_ROWS.filter((x) => x.id !== id); route(); toast("Audio removed");
      };
    } else {
      const x = ACTIVITIES.find((y) => y.id === id);
      c.querySelector(".mm-go").onclick = async () => {
        const note = c.querySelector(".mm-note").value.trim() || null;
        const err = await assignPiece(topic, { kind: x.kind, title: x.title, instructions: x.intro, steps: x.steps, activity_id: x.id, mentor_note: note });
        if (err) { msg(err.message, true); return; }
        route(); toast(`${x.title} given to ${who1()}`);
      };
    }
  }
  const taskBtn = document.getElementById("mm-task");
  if (taskBtn) taskBtn.onclick = async () => {
    const title = document.getElementById("mm-ttitle").value.trim();
    const instructions = document.getElementById("mm-instr").value.trim();
    if (!title) { msg("Add a title.", true); return; }
    if (!instructions) { msg("Say what they need to do.", true); return; }
    const kind = PICK[topic];
    const steps = [{ key: "answer", title, prompt: instructions, upload: false }];
    let activity_id = null;
    if (document.getElementById("mm-keep").checked) {
      const { data, error } = await db.from("mentorship_activities").insert({ topic, kind, title, steps, created_by: window.MENTOR_STAFF?.id || null }).select("*").single();
      if (error) { msg(error.message, true); return; }
      ACTIVITIES.push(data); activity_id = data.id;
    }
    const err = await assignPiece(topic, { kind, title, instructions, steps, activity_id });
    if (err) { msg(err.message, true); return; }
    route(); toast(`Given to ${who1()}`);
  };
  const upBtn = document.getElementById("mm-up"); if (!upBtn) return;
  document.getElementById("mm-up").onclick = async () => {
    const f = document.getElementById("mm-file").files[0];
    const title = document.getElementById("mm-title").value.trim();
    if (!f) { msg("Choose an audio file first.", true); return; }
    if (!title) { msg("Add a title.", true); return; }
    if (f.size > 100 * 1024 * 1024) { msg("That file is over 100MB. Export it as MP3 or M4A instead of WAV.", true); return; }
    const ext = (f.name.split(".").pop() || "m4a").toLowerCase().replace(/[^a-z0-9]/g, "");
    const type = f.type || (ext === "mp3" ? "audio/mpeg" : ext === "wav" ? "audio/wav" : "audio/mp4");
    const btn = document.getElementById("mm-up"); btn.disabled = true; msg("Uploading…");
    const path = `podcast/${crypto.randomUUID()}.${ext}`;
    const up = await db.storage.from(MEDIA_BUCKET).upload(path, f, { contentType: type });
    if (up.error) { btn.disabled = false; msg("Upload failed: " + up.error.message, true); return; }
    const rec = { topic, media: "Podcast", title, path, mime_type: type, size_bytes: f.size,
      duration_s: await audioLength(f), added_by: window.MENTOR_STAFF?.id || null };
    const { data, error } = await db.from("mentorship_media").insert(rec).select("*").single();
    btn.disabled = false;
    if (error) { await db.storage.from(MEDIA_BUCKET).remove([path]); msg("Could not save: " + error.message, true); return; }
    MEDIA_ROWS.push(data); route(); toast("Audio added. Now assign it.");
  };
}
