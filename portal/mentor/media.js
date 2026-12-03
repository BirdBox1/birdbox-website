// portal/mentor/media.js
//
// Real mentorship media in the Topic bank (Nathan, 3 Dec 2026). The rest of
// the Topic bank is still example data; this part is real: audio files
// stored in the private "mentorship-media" bucket, one row each in
// public.mentorship_media (see sql/mentorship-media.sql).
//
// Staff can play, upload and remove audio for a topic, and give it to a
// mentorship week. Mentees with an active mentorship hear audio given to a
// week on /learn/mentorship/ (week 2 audio appears in their week 2).
//
// Loaded as a classic script before app.js, so app.js and topics.js can
// read MEDIA_ROWS and call mediaPanel()/fillMediaPanel().

const MEDIA_BUCKET = "mentorship-media";
let MEDIA_ROWS = [];

async function loadMediaRows() {
  const db = window.MENTOR_DB;
  if (!db || window.MENTOR_STAFF?.local) return;
  const { data, error } = await db.from("mentorship_media").select("*").order("created_at");
  if (error) { console.error("mentorship_media", error); return; }
  MEDIA_ROWS = data || [];
  if ((location.hash || "").startsWith("#topics")) route();
}
window.addEventListener("mentor-ready", () => { loadMediaRows(); });

function realMediaFor(topic) {
  return [...new Set(MEDIA_ROWS.filter((r) => r.topic === topic).map((r) => r.media))];
}

const mmss = (s) => s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "";

function weekOptions(sel) {
  let o = `<option value="">Not given to a week</option>`;
  for (let w = 1; w <= 52; w++) o += `<option value="${w}" ${Number(sel) === w ? "selected" : ""}>Week ${w}</option>`;
  return o;
}

// The audio block shown under an open topic.
function mediaPanel(topic) {
  const rows = MEDIA_ROWS.filter((r) => r.topic === topic);
  return `<div id="mm-panel" style="grid-column:1/-1;margin-top:10px;border-top:1px solid var(--rule2);padding-top:10px">
    <div class="small muted" style="margin-bottom:6px"><b>Audio for this topic</b> · mentees hear it in the week it is given to</div>
    ${rows.map((r) => `<div class="mm-row" data-id="${r.id}" style="display:grid;grid-template-columns:1fr 170px auto;gap:8px;align-items:center;margin-bottom:8px">
        <div><b>${esc(r.title)}</b> <span class="small muted">${esc(r.media)}${r.duration_s ? " · " + mmss(r.duration_s) : ""}</span>
          <audio controls preload="none" style="width:100%;margin-top:4px" data-path="${esc(r.path)}"></audio></div>
        <select class="in mm-week">${weekOptions(r.week)}</select>
        <button class="btn sm mm-del" type="button">Remove</button></div>`).join("") || `<div class="small muted" style="margin-bottom:8px">No audio yet.</div>`}
    <div style="display:grid;grid-template-columns:1fr 1fr 170px auto;gap:8px;align-items:center">
      <input class="in" id="mm-file" type="file" accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/wav,.mp3,.m4a,.wav">
      <input class="in" id="mm-title" placeholder="Title" value="${esc(topic)}">
      <select class="in" id="mm-week">${weekOptions(null)}</select>
      <button class="btn pri" id="mm-up" type="button">Add audio</button>
    </div>
    <div class="small" id="mm-msg" style="margin-top:6px"></div></div>`;
}

const audioLength = (file) => new Promise((res) => {
  const a = new Audio(); const u = URL.createObjectURL(file);
  a.preload = "metadata";
  a.onloadedmetadata = () => { URL.revokeObjectURL(u); res(Number.isFinite(a.duration) ? Math.round(a.duration) : null); };
  a.onerror = () => { URL.revokeObjectURL(u); res(null); };
  a.src = u;
});

// Wires the block up after the page has drawn it.
async function fillMediaPanel(topic) {
  const box = document.getElementById("mm-panel"); if (!box) return;
  const db = window.MENTOR_DB;
  const msg = (t, bad) => { const m = document.getElementById("mm-msg"); if (m) { m.textContent = t; m.style.color = bad ? "var(--bad)" : "var(--good)"; } };
  if (!db || window.MENTOR_STAFF?.local) { msg("Audio needs a real sign-in (not available on localhost).", true); return; }

  for (const a of box.querySelectorAll("audio[data-path]")) {
    const { data } = await db.storage.from(MEDIA_BUCKET).createSignedUrl(a.dataset.path, 3600);
    if (data?.signedUrl) a.src = data.signedUrl;
  }
  for (const row of box.querySelectorAll(".mm-row")) {
    const id = row.dataset.id;
    row.querySelector(".mm-week").onchange = async (e) => {
      const week = e.target.value ? Number(e.target.value) : null;
      const { error } = await db.from("mentorship_media").update({ week }).eq("id", id);
      if (error) { msg(error.message, true); return; }
      const r = MEDIA_ROWS.find((x) => x.id === id); if (r) r.week = week;
      toast(week ? `Given to week ${week}` : "Taken off its week");
    };
    row.querySelector(".mm-del").onclick = async () => {
      const r = MEDIA_ROWS.find((x) => x.id === id); if (!r) return;
      if (!confirm(`Remove "${r.title}"? Mentees will no longer hear it. This can't be undone.`)) return;
      const { error } = await db.from("mentorship_media").delete().eq("id", id);
      if (error) { msg(error.message, true); return; }
      await db.storage.from(MEDIA_BUCKET).remove([r.path]);
      MEDIA_ROWS = MEDIA_ROWS.filter((x) => x.id !== id); route(); toast("Audio removed");
    };
  }
  document.getElementById("mm-up").onclick = async () => {
    const f = document.getElementById("mm-file").files[0];
    const title = document.getElementById("mm-title").value.trim();
    const wv = document.getElementById("mm-week").value;
    if (!f) { msg("Choose an audio file first.", true); return; }
    if (!title) { msg("Add a title.", true); return; }
    if (f.size > 100 * 1024 * 1024) { msg("That file is over 100MB. Export it as MP3 or M4A instead of WAV.", true); return; }
    const ext = (f.name.split(".").pop() || "m4a").toLowerCase().replace(/[^a-z0-9]/g, "");
    const type = f.type || (ext === "mp3" ? "audio/mpeg" : ext === "wav" ? "audio/wav" : "audio/mp4");
    const btn = document.getElementById("mm-up"); btn.disabled = true; msg("Uploading…");
    const path = `podcast/${crypto.randomUUID()}.${ext}`;
    const up = await db.storage.from(MEDIA_BUCKET).upload(path, f, { contentType: type });
    if (up.error) { btn.disabled = false; msg("Upload failed: " + up.error.message, true); return; }
    const rec = { topic, media: "Podcast", title, week: wv ? Number(wv) : null, path, mime_type: type,
      size_bytes: f.size, duration_s: await audioLength(f), added_by: window.MENTOR_STAFF?.id || null };
    const { data, error } = await db.from("mentorship_media").insert(rec).select("*").single();
    btn.disabled = false;
    if (error) { await db.storage.from(MEDIA_BUCKET).remove([path]); msg("Could not save: " + error.message, true); return; }
    MEDIA_ROWS.push(data); route(); toast("Audio added");
  };
}
