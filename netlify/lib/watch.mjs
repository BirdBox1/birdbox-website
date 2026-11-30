// netlify/lib/watch.mjs
//
// The alarm on every server function (Nathan, 30 Nov 2026). Each
// function in netlify/functions/ is wrapped in watch(): if it crashes or
// answers with a server error (500 or above), one row goes into
// public.function_errors. The hourly health check (health-check.mjs)
// emails info@ the list, so at most one email an hour however many
// times something fails.
//
// It never changes what the function does or answers: the same response
// goes back, and a crash is still a crash. Recording can never break a
// function either: it gives up quietly after 3 seconds.

const SUPABASE_URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

async function record(row) {
  if (!SUPABASE_URL || !KEY) return;
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/function_errors`, {
      method: "POST",
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(row),
      signal: AbortSignal.timeout(3000),
    });
  } catch (err) {
    console.error("watch: could not record", row.fn, err?.message);
  }
}

// Only the address, never the query: it can carry tokens and emails.
function where(req) {
  try { return new URL(req.url).pathname; } catch { return null; }
}

export function watch(fn, handler) {
  return async (req, context) => {
    try {
      const res = await handler(req, context);
      if (res && typeof res.status === "number" && res.status >= 500) {
        let body = "";
        try { body = (await res.clone().text()).slice(0, 500); } catch {}
        await record({ fn, status: res.status, message: body || null, path: req && where(req), method: req?.method || null });
      }
      return res;
    } catch (err) {
      await record({
        fn, status: null, message: String(err?.stack || err?.message || err).slice(0, 1500),
        path: req && where(req), method: req?.method || null,
      });
      throw err;
    }
  };
}
