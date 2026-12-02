// portal/mentor/startcall.js
//
// "Start call" for a mentor (Nathan, 3 Dec 2026): asks which language the
// call is in (their usual one picked, and it can't be skipped), then makes
// the Whereby room in that language and opens it. Used by the calendar and
// New mentees. Talks to /.netlify/functions/mentor-call.

import { CALL_LANGUAGES, languageName } from "./languages.js";

const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);

async function call(method, body, query) {
  if (LOCAL) { await new Promise((r) => setTimeout(r, 200)); return method === "GET" ? { booking: { call_language: null, room_open: false, transcribe: true }, usual_language: "es" } : { host_url: "about:blank", language: languageName(body.language) }; }
  const { data: { session } } = await window.MENTOR_DB.auth.getSession();
  if (!session) throw new Error("Please sign in again.");
  const res = await fetch("/.netlify/functions/mentor-call" + (query ? "?" + new URLSearchParams(query) : ""), {
    method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || "Something went wrong.");
  return out;
}

window.startCall = async function startCall(bookingId) {
  let info;
  try { info = await call("GET", null, { booking: bookingId }); } catch (e) { toast(e.message); return; }
  const b = info.booking, pick = b.call_language || info.usual_language || "en";
  const d = document.createElement("div"); d.className = "pal-bg"; d.style.alignItems = "flex-start";
  d.innerHTML = `<div class="pal" style="width:min(460px,94vw);padding:18px;display:flex;flex-direction:column;gap:12px">
    <div class="row between"><b style="font-size:17px">What language is this call in?</b><button class="btn ghost sm" data-x>✕</button></div>
    <p class="small muted" style="margin:0">${b.transcribe ? "The transcript is made in this language, and it can't be changed once the call is under way." : "This call isn't transcribed, but the room still needs its language."}</p>
    <select class="in" id="sc-lang">${CALL_LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === pick ? "selected" : ""}>${l.name}${l.cheap ? "" : " (costs more to transcribe)"}</option>`).join("")}</select>
    ${b.room_open ? `<p class="small" style="margin:0">The room is open in <b>${languageName(b.call_language)}</b>. Choose another language only if that's wrong: a new room is made and the mentee is moved to it.</p>` : ""}
    <div class="row" style="justify-content:flex-end"><button class="btn" data-x>Cancel</button><button class="btn pri" id="sc-go">${b.room_open ? "Go to the call" : "Start call"}</button></div>
    <div id="sc-msg" class="small"></div></div>`;
  document.body.append(d);
  d.querySelectorAll("[data-x]").forEach((x) => x.onclick = () => d.remove());
  d.onclick = (e) => { if (e.target === d) d.remove(); };
  d.querySelector("#sc-go").onclick = async (e) => {
    const lang = d.querySelector("#sc-lang").value;
    // open the tab now, inside the click, so the browser doesn't block it
    const tab = window.open("", "_blank");
    e.target.disabled = true; d.querySelector("#sc-msg").textContent = "Opening the room…";
    try {
      const r = await call("POST", { booking_id: bookingId, language: lang });
      if (tab) tab.location.href = r.host_url; else location.href = r.host_url;
      d.remove(); toast(`Call open in ${r.language}. The mentee can join now.`);
    } catch (err) { if (tab) tab.close(); e.target.disabled = false; d.querySelector("#sc-msg").textContent = err.message; }
  };
};
