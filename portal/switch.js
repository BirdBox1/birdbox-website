// portal/switch.js
//
// The "Programming portal" button, and the other half of it: signing a
// coach in here when they arrive from the programming portal.
//
// - On /portal/ it adds "Programming portal ↗" to the top of the Menu.
// - Sub-pages get the same entry through /portal/menu.js, which calls
//   openTrain() from here.
// - Arriving with ?bbswitch=<token> (sent by the programming portal's
//   own button), the token is exchanged for a session and the page
//   reloads clean, already signed in.
//
// The token itself comes from netlify/functions/portal-switch.mjs.

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm";

const db = createClient(
  "https://yvdmazpxtpuvidlcifnq.supabase.co",
  "sb_publishable_GOrQSPEuHhbKLQMgqsATvg_rKpro7uZ"
);

import { canUseMentor } from "/portal/mentor/access.js";

const LABEL = "Programming portal ↗";

// ---------- arriving from the programming portal ----------

async function consumeSwitch() {
  const q = new URLSearchParams(location.search);
  const token = q.get("bbswitch");
  if (!token) return;

  // Take it out of the address bar straight away, used or not.
  q.delete("bbswitch");
  const clean = location.pathname + (q.toString() ? "?" + q : "") + location.hash;
  try { history.replaceState(null, "", clean); } catch (e) { /* ignore */ }

  const { error } = await db.auth.verifyOtp({ token_hash: token, type: "magiclink" });
  if (error) {
    console.error("Portal switch:", error.message);
    return;             // falls back to the normal sign-in screen
  }
  // The portal has already drawn itself as signed out, so start again.
  location.replace(clean);
}

// ---------- going to the programming portal ----------

// The programming portal opens in its own tab (Mel, 25 Nov 2026), so the
// coach keeps this one. Browsers only allow a new tab straight from the
// click, before any waiting, so callers open it with newTab() and pass it
// in; if it was blocked, this tab goes instead, as before.
export function newTab() {
  const w = window.open("", "_blank");
  if (w) {
    try {
      w.document.title = "Opening…";
      w.document.body.style.cssText = "font:15px system-ui,sans-serif;color:#555;padding:40px";
      w.document.body.textContent = "Opening the programming portal…";
    } catch (e) { /* ignore */ }
  }
  return w;
}

export async function openTrain(el, tab) {
  const was = el ? el.textContent : "";
  if (el) el.textContent = "Opening…";
  try {
    const { data: { session } } = await db.auth.getSession();
    if (!session) throw new Error("Sign in first.");

    const res = await fetch("/.netlify/functions/portal-switch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + session.access_token,
      },
      body: JSON.stringify({ to: "train" }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out.url) throw new Error(out.error || "Could not switch just now.");

    if (tab && !tab.closed) {
      try { tab.opener = null; } catch (e) { /* ignore */ }
      tab.location.href = out.url;
      if (el) el.textContent = was;
    } else {
      location.href = out.url;
    }
  } catch (err) {
    if (tab && !tab.closed) tab.close();
    if (el) {
      el.textContent = err.message;
      setTimeout(() => { el.textContent = was; }, 4000);
    }
  }
}

// ---------- the Menu entry on /portal/ itself ----------

function addToMainMenu() {
  const panel = document.getElementById("menupanel");
  if (!panel || document.getElementById("trainlink")) return;

  const a = document.createElement("a");
  a.id = "trainlink";
  a.className = "linkbtn";
  a.href = "#";
  a.textContent = LABEL;
  a.addEventListener("click", (e) => {
    e.preventDefault();
    openTrain(a, newTab());
  });
  panel.prepend(a);
  addMentorLink(a);
}

// Mentorship: only admins and the build team see the link (access.js).
// The sign-in can still be refreshing when the menu is built (the portal app
// waking up), so if there's no session yet, try again once it arrives
// instead of leaving the link out (Nathan, 3 Dec 2026).
async function addMentorLink(after) {
  if (document.getElementById("mentorlink")) return;
  const { data: { session } } = await db.auth.getSession();
  if (!session) {
    // Never call the database from inside this callback: supabase-js holds
    // its sign-in lock while it runs, and any getSession() would then wait
    // for ever (it froze the Programming portal button, 3 Dec 2026).
    // setTimeout runs it after the callback has finished.
    const { data: sub } = db.auth.onAuthStateChange((_e, s) => {
      if (s) { setTimeout(() => { sub.subscription.unsubscribe(); addMentorLink(after); }, 0); }
    });
    return;
  }
  const { data: staff } = await db.from("staff").select("id, role, active").eq("id", session.user.id).maybeSingle();
  if (!canUseMentor(staff) || document.getElementById("mentorlink")) return;
  const m = document.createElement("a");
  m.id = "mentorlink";
  m.className = "linkbtn";
  m.href = "/portal/mentor/";
  m.textContent = "Mentorship";
  after.after(m);
}

consumeSwitch();

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", addToMainMenu);
} else {
  addToMainMenu();
}
