// netlify/functions/mentor-call.mjs
//
// Starting a BirdBox Mentorship video call (Nathan, 3 Dec 2026).
//
// Whereby fixes the transcription language when a room is made, so no room
// exists until the mentor presses Start call and confirms the language (their
// usual one is picked for them). The room is made then, with transcription
// starting by itself once the second person joins. The mentee's Join button
// in BirdBox Learn waits until then (learn-mentorship.mjs).
// If the language was wrong, Start call again with another language makes a
// new room (allowed in the first minutes) and closes the old one; the mentee's
// Learn page checks every 15 seconds and its Join button follows it.
//
// POST { booking_id, language } -> { host_url }      the booking's mentor, or an admin
// GET  ?booking=<id>            -> { booking, usual_language }
//
// Needs WHEREBY_API_KEY on this site (the same key as the programming app).

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, json, userFrom } from "../lib/directory.mjs";
import { canUseMentor } from "../../portal/mentor/access.js";
import { isCallLanguage, languageName } from "../../portal/mentor/languages.js";

const KEY = process.env.WHEREBY_API_KEY;
const EARLY_MIN = 15;          // can open the room this long before the start
const RESTART_MIN = 10;        // can remake it in another language this long after opening

async function whoIs(req) {
  const user = await userFrom(req);
  if (!user) return null;
  const { data: staff } = await db.from("staff").select("id, full_name, role, active").eq("id", user.id).maybeSingle();
  return staff && staff.active ? staff : null;
}

export async function makeRoom({ endsAt, language, transcribe }) {
  const res = await fetch("https://api.whereby.dev/v1/meetings", {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      // open until an hour after the call's end, so a late finish isn't cut off
      endDate: new Date(Date.parse(endsAt) + 60 * 60000).toISOString(),
      roomMode: "normal",
      fields: ["hostRoomUrl"],
      ...(transcribe ? { liveTranscription: { language, startTrigger: "automatic-2nd-participant", destination: { provider: "whereby" } } } : {}),
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Whereby ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

const __watched = async (req) => {
  const me = await whoIs(req);
  if (!me) return json({ error: "Please sign in again." }, 401);
  if (!canUseMentor(me)) return json({ error: "The mentor portal isn't open yet." }, 403);
  const isAdmin = me.role === "admin";
  const url = new URL(req.url);
  try {
    const id = req.method === "GET" ? url.searchParams.get("booking") : (await req.clone().json().catch(() => ({}))).booking_id;
    const { data: b } = await db.from("mentor_bookings").select("*").eq("id", id || "").maybeSingle();
    if (!b) return json({ error: "Call not found." }, 404);
    if (!isAdmin && b.mentor_id !== me.id) return json({ error: "This isn't your call." }, 403);
    const { data: set } = await db.from("mentor_settings").select("call_language").eq("staff_id", b.mentor_id).maybeSingle();
    const usual = set?.call_language || "en";

    if (req.method === "GET") return json({ booking: { id: b.id, starts_at: b.starts_at, ends_at: b.ends_at, status: b.status, call_language: b.call_language, room_open: !!b.host_url, transcribe: b.transcribe }, usual_language: usual });
    if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

    const body = await req.json().catch(() => ({}));
    const language = String(body.language || "");
    if (!isCallLanguage(language)) return json({ error: "Choose the language this call is in." }, 400);
    if (b.status !== "booked") return json({ error: "This call isn't booked." }, 409);
    const now = Date.now();
    if (now < Date.parse(b.starts_at) - EARLY_MIN * 60000) return json({ error: `You can start the call from ${EARLY_MIN} minutes before it begins.` }, 409);
    if (now > Date.parse(b.ends_at) + 60 * 60000) return json({ error: "This call's time has passed." }, 409);

    // Already open in this language: just go back in.
    if (b.host_url && b.call_language === language) return json({ host_url: b.host_url, language: languageName(language) });
    // Open in another language: remake only in the first minutes.
    if (b.host_url && b.room_opened_at && now - Date.parse(b.room_opened_at) > RESTART_MIN * 60000) {
      return json({ error: `The call has been open in ${languageName(b.call_language)} for more than ${RESTART_MIN} minutes, so the language can't be changed now.` }, 409);
    }
    if (!KEY) return json({ error: "The video calls aren't connected yet (Whereby key missing). Tell Nathan." }, 503);

    const room = await makeRoom({ endsAt: b.ends_at, language, transcribe: !!b.transcribe });
    // the room in the old language is closed, so nobody can end up in it
    if (b.meeting_id) await fetch(`https://api.whereby.dev/v1/meetings/${encodeURIComponent(b.meeting_id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${KEY}` } })
      .catch((err) => console.error("mentor-call delete old room", err.message));
    const patch = { room_url: room.roomUrl, host_url: room.hostRoomUrl || room.roomUrl, meeting_id: room.meetingId || null,
      call_language: language, room_opened_at: new Date(now).toISOString() };
    const { error } = await db.from("mentor_bookings").update(patch).eq("id", b.id);
    if (error) throw error;
    return json({ host_url: patch.host_url, language: languageName(language) });
  } catch (err) {
    console.error("mentor-call", err);
    return json({ error: "The call couldn't be opened. Please try again." }, 500);
  }
};
export default watch("mentor-call", __watched);
