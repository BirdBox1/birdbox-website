// netlify/functions/mentorship-mentors.mjs
//
// GET -> { mentors: [{ id, name, region, photo, founder }] }
//
// The mentor team for /mentorship/ and the pre-registration form: the
// coaches in portal/mentor/mentor-team.js (staff poll + Jessica, 25 Nov 2026),
// as long as they are still active staff. Region comes from their staff
// country. Public: name, region and their team-page photo only.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, json } from "../lib/directory.mjs";
import { MENTOR_TEAM, priceOf } from "../../portal/mentor/mentor-team.js";

const REGION = (c) => {
  if (!c) return "";
  if (["US", "CA", "MX", "BR", "AR", "CL", "CO", "PE", "UY"].includes(c)) return "Americas";
  if (["AU", "NZ", "JP", "SG", "HK", "TW", "KR", "CN", "PH", "TH", "MY", "ID", "IN"].includes(c)) return "Asia-Pacific";
  if (["ZA", "NG", "KE", "EG", "MA"].includes(c)) return "Africa";
  if (["AE", "SA", "QA", "IL", "TR", "KW", "BH", "OM"].includes(c)) return "Middle East";
  return "Europe";
};

const __watched = async () => {
  // Places left update as mentees are allocated, so keep the cache short.
  try {
    const { data, error } = await db.from("staff").select("id, country, active").in("id", MENTOR_TEAM.map((m) => m.id));
    if (error) throw error;
    const byId = Object.fromEntries((data || []).map((s) => [s.id, s]));
    // No country on their staff record? Use their current travel base (coach_bases),
    // the latest one that has started.
    const today = new Date().toISOString().slice(0, 10);
    const { data: bases } = await db.from("coach_bases").select("staff_id, country, effective_from")
      .in("staff_id", MENTOR_TEAM.map((m) => m.id)).lte("effective_from", today).order("effective_from", { ascending: false });
    const baseCountry = {};
    (bases || []).forEach((b) => { if (b.country && !baseCountry[b.staff_id]) baseCountry[b.staff_id] = b.country; });
    // Places: what each mentor set in their calendar page (0 until they do),
    // minus mentees already allocated to them.
    const { data: sets } = await db.from("mentor_settings").select("staff_id, places").in("staff_id", MENTOR_TEAM.map((m) => m.id));
    const places = Object.fromEntries((sets || []).map((x) => [x.staff_id, x.places || 0]));
    const taken = {};
    const { data: apps } = await db.from("mentor_applications").select("mentor_id").not("mentor_id", "is", null).not("status", "in", "(withdrawn,declined,pending_card)");
    (apps || []).forEach((a) => { taken[a.mentor_id] = (taken[a.mentor_id] || 0) + 1; });
    const mentors = MENTOR_TEAM.filter((m) => byId[m.id]?.active)
      .map((m) => ({ id: m.id, name: m.name, founder: !!m.founder, region: REGION(byId[m.id].country || baseCountry[m.id]), photo: `/birdbox-team/${m.photo}.jpeg`,
        price: priceOf(m), placesLeft: Math.max(0, (places[m.id] || 0) - (taken[m.id] || 0)) }));
    return json({ mentors }, 200, "public, max-age=60");
  } catch (err) {
    console.error("mentorship-mentors", err);
    return json({ mentors: MENTOR_TEAM.map((m) => ({ id: m.id, name: m.name, founder: !!m.founder, region: "", photo: `/birdbox-team/${m.photo}.jpeg`, price: priceOf(m), placesLeft: 0 })) }, 200, "no-store");
  }
};
export default watch("mentorship-mentors", __watched);
