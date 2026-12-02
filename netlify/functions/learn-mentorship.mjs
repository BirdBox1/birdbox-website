// netlify/functions/learn-mentorship.mjs
//
// GET -> { application: null | { status, first_name, starts_on, created_at, mentor } }
//
// The signed-in person's own BirdBox Mentorship pre-registration, for the
// Mentorship tab in BirdBox Learn (Nathan, 2 Dec 2026). Found by their
// login email. mentor_applications has no browser access, so this is the
// only way the tab can see it, and it only ever returns their own.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import { db, json, userFrom } from "../lib/directory.mjs";
import { MENTOR_TEAM } from "../../portal/mentor/mentor-team.js";

const __watched = async (req) => {
  const user = await userFrom(req);
  if (!user?.email) return json({ error: "Please log in again." }, 401);
  try {
    const { data, error } = await db.from("mentor_applications")
      .select("status, first_name, mentor_id, starts_on, created_at")
      .ilike("email", user.email.replace(/[%_\\]/g, "\\$&"))
      .order("created_at", { ascending: false }).limit(5);
    if (error) throw error;
    // The live one if there is one; otherwise the latest (withdrawn / declined).
    const rows = data || [];
    const a = rows.find((r) => !["withdrawn", "declined"].includes(r.status)) || rows[0];
    if (!a) return json({ application: null }, 200, "private, no-store");
    let mentor = null;
    if (a.mentor_id) {
      const t = MENTOR_TEAM.find((m) => m.id === a.mentor_id);
      const { data: s } = await db.from("staff").select("full_name").eq("id", a.mentor_id).maybeSingle();
      mentor = { name: s?.full_name || t?.name || "Your mentor", photo: t ? `/birdbox-team/${t.photo}.jpeg` : null };
    }
    return json({ application: { status: a.status, first_name: a.first_name, starts_on: a.starts_on, created_at: a.created_at, mentor } }, 200, "private, no-store");
  } catch (err) {
    console.error("learn-mentorship", err);
    return json({ error: "Something went wrong." }, 500);
  }
};
export default watch("learn-mentorship", __watched);
