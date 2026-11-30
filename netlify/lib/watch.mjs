// netlify/lib/watch.mjs
//
// The alarm on every server function (Nathan, 30 Nov 2026). Each
// function in netlify/functions/ is wrapped in watch(). One row goes into
// public.function_errors when:
//
//   - the function crashes, or answers with a server error (500 or above)
//   - a call it makes to the database or an outside service fails, even
//     when the function's own code ignores the failure (step 4, 30 Nov:
//     hundreds of database reads only look at the data and never at the
//     error, which is how the hoodie lookup failed unseen for three days)
//
// The hourly health check (health-check.mjs) emails info@ the list, so at
// most one email an hour however many times something fails.
//
// It never changes what the function does or answers: the same response
// goes back, a crash is still a crash, and every call gets the same answer
// it would have had. Recording can never break a function: it gives up
// quietly after 3 seconds. Only addresses are recorded, never the part
// after "?", which can carry emails and tokens.
//
// watch.mjs must be the FIRST import in each function file: the database
// library keeps hold of fetch when it starts, so the watching has to be in
// place before anything else loads.

const SUPABASE_URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SB_HOST = (() => { try { return new URL(SUPABASE_URL).host; } catch { return ""; } })();
const OWN_HOSTS = /(^|\.)birdboxcoaching\.com$|\.netlify\.app$/;

const realFetch = globalThis.fetch;
let FN = "unknown";          // this file's function (one per bundle)
let watchCalls = true;       // the health check turns this off: it reports its own
let budget = 20;             // rows per run, so one loop cannot flood the table

async function record(row) {
  if (!SUPABASE_URL || !KEY || budget <= 0) return;
  budget--;
  try {
    await realFetch(`${SUPABASE_URL}/rest/v1/function_errors`, {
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

// Is this failed answer a real problem, or a normal outcome?
//   database: every error except "no row found", "already there" and an
//             expired sign-in; sign-in, files and edge functions: server
//             errors only (wrong password, file not found are normal)
//   email service: every error
//   anything else: server errors and refused keys (401/403); other 4xx
//             answers (not found, card declined) are normal outcomes
function isProblem(url, status, body) {
  if (status < 400) return false;
  if (url.host === SB_HOST) {
    const p = url.pathname;
    if (p.startsWith("/rest/v1/")) {
      if (/PGRST116|"23505"|PGRST301|JWT expired/.test(body)) return false;
      return true;
    }
    return status >= 500 || ((status === 401 || status === 403) && p.startsWith("/storage/"));
  }
  if (url.host === "api.resend.com") return true;
  return status >= 500 || status === 401 || status === 403;
}

globalThis.fetch = async (input, init) => {
  let url = null;
  try { url = new URL(typeof input === "string" ? input : input?.url || String(input)); } catch {}
  const skip = !watchCalls || !url || OWN_HOSTS.test(url.host)
    || (url.host === SB_HOST && url.pathname === "/rest/v1/function_errors");
  if (skip) return realFetch(input, init);
  const method = init?.method || (typeof input === "object" && input?.method) || "GET";
  let res;
  try {
    res = await realFetch(input, init);
  } catch (err) {
    await record({ fn: FN, status: null, method, path: null,
      message: `Call failed: ${method} ${url.host}${url.pathname}: ${String(err?.message || err).slice(0, 300)}` });
    throw err;
  }
  if (res.status >= 400) {
    let body = "";
    try { body = (await res.clone().text()).slice(0, 400); } catch {}
    if (isProblem(url, res.status, body)) {
      await record({ fn: FN, status: res.status, method, path: null,
        message: `Call failed: ${method} ${url.host}${url.pathname} answered ${res.status}: ${body}` });
    }
  }
  return res;
};

export function watch(fn, handler, { calls = true } = {}) {
  FN = fn;
  watchCalls = calls;
  return async (req, context) => {
    budget = 20;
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
