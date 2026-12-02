// netlify/functions/whereby-webhook.mjs
//
// Whereby → website (Nathan, 3 Dec 2026): when a BirdBox Mentorship call's
// transcript is ready ("transcription.finished"), save it on the call
// (mentor_bookings.transcript) and tell the mentor and info@. Only the text
// is kept, never video (Nathan, 26 Nov).
//
// Whereby gives up after 5 seconds and retries only on a 5xx, so this stays
// quick: it records the transcription id first, then tries to fetch the
// text. If that's slow or fails, the hourly job (mentorship-followup.mjs)
// fetches it later.
//
// Set up in Whereby (Configure → Webhooks): this URL, events
// transcription.finished and transcription.failed. Needs WHEREBY_API_KEY and
// WHEREBY_WEBHOOK_SECRET (that webhook's signing secret) on this site.
// The programming app has its own Whereby webhook; this one ignores
// anything that isn't a mentorship call.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import crypto from "node:crypto";
import { db, json, sendMail, OFFICE } from "../lib/directory.mjs";
import { fetchTranscript } from "../lib/mentorship-flow.mjs";

const SECRET = process.env.WHEREBY_WEBHOOK_SECRET;
const MAX_AGE_MS = 5 * 60 * 1000;

function validSignature(raw, header) {
  if (!SECRET || !header) return false;
  const m = /t=(\d+),\s*v1=([a-f0-9]+)/i.exec(header);
  if (!m) return false;
  const [, ts, sig] = m;
  if (Math.abs(Date.now() - Number(ts) * 1000) > MAX_AGE_MS) return false;
  const expected = crypto.createHmac("sha256", SECRET).update(`${ts}.${raw}`).digest("hex");
  const a = Buffer.from(expected, "utf8"), b = Buffer.from(sig, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const __watched = async (req) => {
  if (req.method !== "POST") return json({ ok: true });
  const raw = await req.text();
  if (!validSignature(raw, req.headers.get("whereby-signature"))) return json({ error: "Bad signature" }, 401);
  let event; try { event = JSON.parse(raw); } catch { return json({ ok: true }); }
  const d = event.data || {};
  if (!["transcription.finished", "transcription.failed"].includes(event.type)) return json({ ok: true });

  // roomName is the last part of the room's address
  const tail = String(d.roomName || "").replace(/^\//, "");
  if (!tail) return json({ ok: true });
  const { data: b } = await db.from("mentor_bookings").select("id, mentor_id, mentee_name, transcript").like("room_url", `%/${tail}`).maybeSingle();
  if (!b) return json({ ok: true }); // not a mentorship call

  if (event.type === "transcription.failed") {
    await sendMail({ to: OFFICE, subject: `Transcript failed: call with ${b.mentee_name}`, text: `Whereby couldn't make the transcript for the call with ${b.mentee_name} (${d.error || "no reason given"}). The mentor will need to write the Discovery Report from their notes.` });
    return json({ ok: true });
  }
  if (b.transcript) return json({ ok: true });
  await db.from("mentor_bookings").update({ transcription_id: d.transcriptionId || null }).eq("id", b.id);
  try { await fetchTranscript(b.id, 3500); } catch (err) { console.error("whereby-webhook fetch", err.message); }
  return json({ ok: true });
};
export default watch("whereby-webhook", __watched);
