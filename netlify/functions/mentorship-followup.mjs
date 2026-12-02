// netlify/functions/mentorship-followup.mjs
//
// Nobody gets lost (Nathan, 2 Dec 2026). Someone who fills in the
// BirdBox Mentorship form but leaves at the Stripe card page has their
// details saved, but no card and no email to the office. Every hour this
// emails info@ about anyone whose form was last touched 1 to 2 hours ago
// and still has no card saved, with their details, so the office can
// follow up. Each person is in exactly one hourly window, so one email
// each. Nothing is sent to the person.
//
// Finished applications are already emailed to info@ by the Stripe
// webhook (netlify/lib/mentorship-apply.mjs) and appear on New mentees.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, sendMail, OFFICE } from "../lib/directory.mjs";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const __watched = async () => {
  const now = Date.now();
  const { data, error } = await db.from("mentor_applications")
    .select("id, email, first_name, last_name, phone, country, tz, answers, updated_at")
    .eq("status", "pending_card")
    .gte("updated_at", new Date(now - 2 * 3600000).toISOString())
    .lt("updated_at", new Date(now - 3600000).toISOString());
  if (error) throw error;
  for (const a of data || []) {
    const x = a.answers || {};
    const lines = [
      `${a.first_name} ${a.last_name} started pre-registering for BirdBox Mentorship but didn't save a card on the Stripe page, so their place isn't held and they aren't on New mentees.`,
      `Email: ${a.email}${a.phone ? " · Phone / WhatsApp: " + a.phone : ""}`,
      `Country: ${a.country || "-"} · time zone ${a.tz || "-"}`,
      `Role: ${x.role || "-"} · coaching ${x.years || "-"} years${x.gym ? " · " + x.gym : ""}`,
      `Help with: ${(x.help || []).join(", ") || "-"}`,
      x.why ? `In their words: "${x.why}"` : "",
      `If they say they did save a card, check Stripe: the card may be saved but our site missed it.`,
      `They can finish at https://birdboxcoaching.com/mentorship/apply/ with the same email (it picks up where they left off).`,
    ].filter(Boolean);
    await sendMail({ to: OFFICE, subject: `Mentorship form not finished: ${a.first_name} ${a.last_name}`,
      text: lines.join("\n\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join(""),
      onceKey: `ma-unfinished-${a.id}-${a.updated_at}` });
  }
  return new Response(`checked, ${(data || []).length} unfinished`);
};
export default watch("mentorship-followup", __watched);
export const config = { schedule: "17 * * * *" };
