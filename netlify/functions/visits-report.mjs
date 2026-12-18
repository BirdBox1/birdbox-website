import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
// netlify/functions/visits-report.mjs
//
// The figures for /portal/visits/ (Nathan, 18 Dec 2026). Admins only,
// read only. What is counted, and how, is in visit.mjs and
// sql/site-visits.sql.
//
// GET ?days=7 | 30 | 90 | 365   (30 if left out)

import { db, json, userFrom } from "../lib/directory.mjs";

const ALLOWED = new Set([7, 30, 90, 365]);

const __watched = async (req) => {
  const user = await userFrom(req);
  if (!user) return json({ error: "Please sign in again." }, 401);
  const { data: staff } = await db.from("staff").select("id, role, active").eq("id", user.id).maybeSingle();
  if (!staff || !staff.active || staff.role !== "admin") return json({ error: "Admins only." }, 403);

  const asked = Number(new URL(req.url).searchParams.get("days"));
  const days = ALLOWED.has(asked) ? asked : 30;
  const to = new Date();
  const from = new Date(to.getTime() - days * 86400000);

  const { data, error } = await db.rpc("site_visits_summary", { p_from: from.toISOString(), p_to: to.toISOString() });
  if (error) {
    console.error("visits-report:", error.message);
    return json({ error: "The visitor figures could not be loaded. Try again in a minute." }, 500);
  }
  const { data: first } = await db.from("site_visits").select("at").order("at", { ascending: true }).limit(1).maybeSingle();
  return json({ ...data, days, from: from.toISOString(), to: to.toISOString(), counting_since: first?.at || null });
};

export default watch("visits-report", __watched);
