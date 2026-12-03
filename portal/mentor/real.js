// portal/mentor/real.js
//
// The mentor portal goes live for admins (Nathan, 3 Dec 2026): no "being
// built" strip and no example data. Loaded after app.js (classic script), so
// it replaces app.js's example Today, My mentees, nav counts and search with
// real data, and hides the screens that still only have example data
// (Review studio, Messages, My pay, admin Overview / Mentors / Payouts /
// Content requests) until they are built for real.
//
// Real data: mentees = active learn_mentorships (+ photo from mentee_profiles),
// work = mentorship_assignments, audio = mentorship_media (all from media.js),
// new mentees / calendar / calls = applications.js, calendar.js, startcall.js.

const NOT_YET = ["review", "messages", "my-pay", "learner", "mentee", "a-overview", "a-mentors", "a-payouts", "a-content"];

// what this signed-in mentor can see: admins every mentee, others their own
const isAdminReal = () => window.MENTOR_STAFF?.role === "admin";
const myMentees = () => REAL_MENTEES.filter((m) => isAdminReal() || m.mentor_id === window.MENTOR_STAFF?.id);
const weekNo = (m) => Math.max(1, Math.floor((Date.now() - new Date(m.start_date + "T00:00:00")) / 86400000 / 7) + 1);
const mFirst = (m) => (menteeName(m) || "").split(" ")[0];
const workOf = (m) => ASSIGNED.filter((a) => a.mentorship_id === m.id);
const hasPhoto = (m) => !!MENTEE_PROFILES.get(m.id)?.photo_path;
const dmy = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

function tidyShell() {
  document.querySelector(".strip")?.remove();
  // app.js still reads the old "view as" box on start-up, so hide it rather than remove it
  const me = document.querySelector(".side .me"); if (me) me.style.display = "none";
  for (const r of NOT_YET) document.querySelectorAll(`.nav a[data-r="${r}"]`).forEach((a) => a.remove());
}
tidyShell();

// Screens that only have example data send you to Today. Set once every
// script has registered its screens (studio.js and pay.js load after this).
window.addEventListener("mentor-ready", () => {
  for (const r of NOT_YET) ROUTES[r] = () => go("today");
  if (NOT_YET.includes(location.hash.slice(1).split("/")[0])) go("today");
});

counts = function () {
  const n = document.getElementById("ct-mentees"); if (n) n.textContent = myMentees().length || "";
  document.getElementById("nav-admin")?.classList.toggle("hidden", !isAdminReal());
};

// ---------------- TODAY ----------------
ROUTES.today = (el) => {
  const ms = myMentees();
  const todo = [];
  for (const m of ms) {
    for (const a of workOf(m).filter((a) => a.completed_at && !a.mentor_comment)) {
      todo.push({ ic: "✓", bg: "var(--good-soft, #e3f5ec)", fg: "var(--good)", t: `Reply to ${mFirst(m)}: ${a.title}`, s: `Done ${dmy(a.completed_at)}${a.mentee_response ? " · “" + a.mentee_response.slice(0, 80) + (a.mentee_response.length > 80 ? "…" : "") + "”" : ""}`, href: "/portal/mentorship/", m });
    }
    if (!hasPhoto(m)) todo.push({ ic: "◍", bg: "var(--warn-soft)", fg: "var(--warn)", t: `${mFirst(m)} hasn't completed their profile`, s: "Their work stays locked until they add a photo and details", href: "/portal/mentorship/", m });
    if (!workOf(m).some((a) => !a.completed_at)) todo.push({ ic: "☰", bg: "var(--rule2)", fg: "var(--muted)", t: `Assign ${mFirst(m)}'s next piece`, s: "Nothing open right now", go: "topics", pick: m.id, m });
  }
  const said = ms.flatMap((m) => workOf(m).filter((a) => a.completed_at).map((a) => ({ m, a })))
    .sort((x, y) => y.a.completed_at.localeCompare(x.a.completed_at)).slice(0, 4);
  const hello = new Date().getHours() < 12 ? "Morning" : new Date().getHours() < 18 ? "Afternoon" : "Evening";
  const name = (window.MENTOR_STAFF?.full_name || "").split(" ")[0];
  el.innerHTML = `<div class="page">
    <div class="ph"><div><div class="eyebrow">${new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</div><h1>${hello}${name ? ", " + esc(name) : ""}</h1>
      <p>${ms.length} mentee${ms.length === 1 ? "" : "s"} · ${todo.length} thing${todo.length === 1 ? "" : "s"} to do</p></div>
      <div class="row"><button class="btn" onclick="go('calendar')">▦ Availability</button><button class="btn pri" onclick="go('topics')">☰ Topic bank</button></div></div>
    <div class="grid g2">
      <div class="card"><div class="pad" style="padding-bottom:6px"><h2 class="sec">To do</h2></div>
        ${todo.length ? todo.map((x, i) => `<div class="todo" data-i="${i}" style="cursor:pointer"><span class="ic" style="background:${x.bg};color:${x.fg}">${x.ic}</span><div><b>${esc(x.t)}</b><div class="small muted">${esc(x.s)}</div></div>${menteeAvatar(x.m, 28)}</div>`).join("") : '<div class="empty">Nothing waiting. Nice.</div>'}
      </div>
      <div class="card"><div class="pad" style="padding-bottom:6px"><h2 class="sec">What your mentees said</h2></div>
        ${said.length ? said.map(({ m, a }) => `<div class="todo" onclick="location.href='/portal/mentorship/'" style="cursor:pointer">${menteeAvatar(m, 28)}<div><b>${esc(mFirst(m))} finished “${esc(a.title)}”</b><div class="small muted">${a.mentee_response ? esc(a.mentee_response.slice(0, 140)) : "No notes added"} · ${dmy(a.completed_at)}</div></div></div>`).join("") : '<div class="empty">When mentees finish their work, their notes appear here.</div>'}
      </div>
    </div>
    <p class="small muted" style="margin-top:20px">Shortcuts: <kbd>⌘K</kbd> search mentees, topics and audio · <kbd>g</kbd> then <kbd>t</kbd> today · <kbd>m</kbd> mentees · <kbd>c</kbd> calendar · <kbd>b</kbd> topic bank</p>
  </div>`;
  el.querySelectorAll(".todo[data-i]").forEach((d) => d.onclick = () => {
    const x = todo[+d.dataset.i];
    if (x.href) location.href = x.href; else { if (x.pick) assignTo = x.pick; go(x.go); }
  });
};

// ---------------- MY MENTEES ----------------
ROUTES.mentees = (el) => {
  const ms = myMentees();
  el.innerHTML = `<div class="page">
    <div class="ph"><div><h1>${isAdminReal() ? "All mentees" : "My mentees"}</h1><p>${ms.length} active · add or edit mentees on the <a href="/portal/mentorship/">Mentorship page</a></p></div></div>
    <div class="card">${ms.length ? `<table><thead><tr><th>Mentee</th><th>Week</th><th>Work</th><th>Last done</th><th></th></tr></thead><tbody>
      ${ms.map((m) => { const w = workOf(m), d = w.filter((a) => a.completed_at), last = d.slice().sort((x, y) => y.completed_at.localeCompare(x.completed_at))[0], p = MENTEE_PROFILES.get(m.id);
        return `<tr><td><div class="row">${menteeAvatar(m, 36)}<div><b>${esc(menteeName(m))}</b><div class="small muted">${esc([p?.headline, [p?.gym_name, p?.city].filter(Boolean).join(", ")].filter(Boolean).join(" · ") || m.email)}${hasPhoto(m) ? "" : " · profile not complete"}</div></div></div></td>
          <td>Week ${weekNo(m)}</td>
          <td>${w.length ? `${d.length} of ${w.length} done` : '<span class="muted">Nothing yet</span>'}</td>
          <td class="small">${last ? `${esc(last.title)} · ${dmy(last.completed_at)}` : '<span class="muted">—</span>'}</td>
          <td><div class="row"><button class="btn sm pri" data-assign="${m.id}">Assign work</button><a class="btn sm" href="/portal/mentorship/">Open</a></div></td></tr>`; }).join("")}
      </tbody></table>` : '<div class="empty">No active mentees yet. Add them on the <a href="/portal/mentorship/">Mentorship page</a>.</div>'}</div></div>`;
  el.querySelectorAll("[data-assign]").forEach((b) => b.onclick = () => { assignTo = b.dataset.assign; go("topics"); });
};

// ---------------- SEARCH (⌘K): mentees, pages, topics and audio titles ----------------
palRender = function () {
  const q = $("pal-in").value.toLowerCase();
  const pages = [["Today", "today"], ["My mentees", "mentees"], ["New mentees", "new"], ["Calendar & availability", "calendar"], ["Topic bank", "topics"],
    ...(isAdminReal() ? [["Admin: New mentees", "a-allocate"]] : [])];
  const ms = myMentees().map((m) => [menteeName(m), "mentees", "Mentee"]);
  const tp = Object.entries(BANK).flatMap(([k, b]) => b.rows.map((r) => [r[0], "topics", b.label + " topic", k]));
  const au = MEDIA_ROWS.map((r) => { const k = Object.entries(BANK).find(([, b]) => b.rows.some((x) => x[0] === r.topic))?.[0];
    return [r.title, "topics", "Audio · " + r.topic, k, r.topic]; });
  palItems = [...ms, ...pages.map((p) => [p[0], p[1], "Page"]), ...au, ...tp]
    .filter((x) => !q || (x[0] + " " + (x[4] || "")).toLowerCase().includes(q)).slice(0, 14);
  palSel = Math.min(palSel, palItems.length - 1); if (palSel < 0) palSel = 0;
  $("pal-res").innerHTML = palItems.map((x, i) => `<div class="it ${i === palSel ? "sel" : ""}" data-i="${i}">${esc(x[0])}<small>${esc(x[2])}</small></div>`).join("") || '<div class="it muted">Nothing found</div>';
  $("pal-res").querySelectorAll("[data-i]").forEach((d) => d.onclick = () => palGo(+d.dataset.i));
};
palGo = function (i) {
  const x = palItems[i]; if (!x) return; closePal();
  if (x[3]) { bkTab = x[3]; bkQ = ""; bkOpen = x[3] + "|" + (x[4] || x[0]); }
  if (x[1] === location.hash.slice(1)) route(); else go(x[1]);
};

// Topic bank dots: only what is really saved for a topic (no example media).
madeFor = (bank, topic) => realMediaFor(topic);
