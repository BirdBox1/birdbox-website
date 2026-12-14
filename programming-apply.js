// The one-to-one application (Nathan, 1 Dec 2026): one form on the TGC and
// TCC programming pages and in BirdBox Learn.
//
// There is no list price and no tier to choose. The person tells us what
// they need; their coach talks it through on a call, then picks Bespoke or
// Full and gives them a monthly price on Accept (the app's apply and
// application-action functions). Nothing is paid until then.
//
// The pages put an empty box in their Apply section and this file fills it:
//   <section id="apply" data-brand="tgc"> … <div data-apply-form></div>
// BirdBox Learn imports mountApplyForm and fills in what it already knows.

const APPLY = "https://app.birdboxcoaching.com/.netlify/functions/apply";

// the same list as the plan cards' country choice (programming-sales.js)
const COUNTRIES = ["IE", "GB", "US", "CA", "AU", "NZ", "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
  "DE", "GR", "HU", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "CH", "NO",
  "IS", "LI", "AE", "SA", "QA", "IL", "ZA", "MX", "BR", "AR", "CL", "CO", "JP", "KR", "SG", "HK", "IN", "TH",
  "MY", "PH", "ID", "CN", "TW", "TR", "UA", "RS"];
const regionName = (c) => { try { return new Intl.DisplayNames(["en"], { type: "region" }).of(c); } catch { return c; } };

const SESSIONS = ["1-2", "3-4", "5-7", "8-10", "10+"];

// a coach's own link, ?coach=barney (Nathan, 2 Dec 2026): the application
// goes to that coach. Kept for this visit in case they look round the site first.
function coachLink() {
  let c = "";
  try { c = new URLSearchParams(location.search).get("coach") || ""; } catch { /* none */ }
  c = c.toLowerCase().replace(/[^a-z]/g, "").slice(0, 40);
  try {
    if (c) sessionStorage.setItem("bbap-coach", c);
    else c = sessionStorage.getItem("bbap-coach") || "";
  } catch { /* storage off: the link still works on this page */ }
  return c;
}

let n = 0;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export function mountApplyForm(box, opts = {}) {
  if (!box) return;
  const brand = opts.brand || "tgc";
  const p = "ap" + (++n) + "-";
  const id = (k) => p + k;
  const names = COUNTRIES.map((c) => [c, regionName(c)]).sort((a, b) => a[1].localeCompare(b[1]));
  const field = (k, label, control, extra = "") =>
    `<div class="l1-field bbap-field"${extra}><label for="${id(k)}">${label}</label>${control}</div>`;

  box.classList.add("bbap");
  box.innerHTML =
    `<div class="ps-names bbap-two">` +
      field("first", "First name", `<input id="${id("first")}" type="text" autocomplete="given-name" maxlength="80" value="${esc(opts.first)}">`) +
      field("last", "Surname", `<input id="${id("last")}" type="text" autocomplete="family-name" maxlength="80" value="${esc(opts.last)}">`) +
    `</div>` +
    field("email", "Email", `<input id="${id("email")}" type="email" autocomplete="email" maxlength="254" value="${esc(opts.email)}">`) +
    field("country", "Country", `<select id="${id("country")}" autocomplete="country"><option value="">Choose your country</option>` +
      names.map(([c, nm]) => `<option value="${c}">${esc(nm)}</option>`).join("") +
      `<option value="ZZ">Another country</option></select>`) +
    field("for", "What are you training for?", `<select id="${id("for")}"><option value="">Choose one</option>` +
      `<option value="compete">Competing</option><option value="fitness">General fitness and skills</option></select>`) +
    field("sessions", "How many sessions a week would you like programmed?", `<select id="${id("sessions")}"><option value="">Choose one</option>` +
      SESSIONS.map((s) => `<option value="${s}">${s.replace("-", " to ")} a week</option>`).join("") + `</select>`) +
    field("years", "How long have you been training?", `<input id="${id("years")}" type="text" maxlength="200" placeholder="For example, 4 years of CrossFit">`) +
    field("goals", "What are your goals?", `<textarea id="${id("goals")}" placeholder="What you want to achieve, and by when if there is a date."></textarea>`) +
    field("kit", "What gym and kit can you use?", `<textarea id="${id("kit")}" placeholder="For example, a CrossFit gym with rings and a rower, or a home gym."></textarea>`) +
    field("injuries", "Any injuries, or anything we should work around?", `<textarea id="${id("injuries")}" placeholder="Leave it empty if there is nothing."></textarea>`) +
    field("edu", "Have you attended any BirdBox education before?", `<select id="${id("edu")}"><option value="">Choose one</option>` +
      `<option value="no">No</option><option value="yes">Yes</option></select>`) +
    field("eduwhich", "Which one?", `<input id="${id("eduwhich")}" type="text" maxlength="200" placeholder="For example, TCC Level 1 or a TGC seminar">`, " hidden") +
    field("coach", "Coach you would like", `<select id="${id("coach")}"><option value="">Leave it to BirdBox</option></select>` +
      `<p class="l1-form__note bbap-help">Your preferred coach depends on their availability. If they can&rsquo;t take you on, BirdBox will assign the most suitable coach for you.</p>`) +
    `<input id="${id("website")}" type="text" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px">` +
    `<button class="${opts.buttonClass || "tcc-cta"} bbap-send" type="button" id="${id("send")}">Send Application &rarr;</button>` +
    `<p class="l1-form__note bbap-note" id="${id("note")}" role="status"></p>`;

  const $ = (k) => document.getElementById(id(k));
  if (opts.country && [...$("country").options].some((o) => o.value === opts.country)) $("country").value = opts.country;
  // a country they choose is kept when the page guesses again
  $("country").addEventListener("change", () => { $("country").dataset.picked = "1"; });
  $("edu").onchange = () => { $("eduwhich").closest(".l1-field").hidden = $("edu").value !== "yes"; };

  // coaches with room for one-to-one, as a preference
  const loadCoaches = () => fetch(APPLY).then((r) => r.json()).then((d) => {
    for (const c of d.coaches || []) $("coach").appendChild(new Option(c.name, c.id));
  }).catch(() => { /* the office matches them */ });

  // through a coach's own link: say who it is with instead of the choice
  let link = opts.coachLink ?? coachLink();
  if (link) {
    fetch(APPLY + "?coach=" + encodeURIComponent(link)).then((r) => r.json()).then((d) => {
      if (!d.coach) { link = ""; return loadCoaches(); }
      // the coach goes at the top, with their photo, so it is the first
      // thing they see (Nathan, 2 Dec 2026); the choice further down goes
      $("coach").closest(".l1-field").remove();
      const top = document.createElement("div");
      top.className = "bbap-coachtop";
      top.style.cssText = "display:flex;align-items:center;gap:16px;margin:0 0 22px";
      top.innerHTML = (d.coach.photo ? `<img src="${esc(d.coach.photo)}" alt="" width="72" height="72"
          style="width:72px;height:72px;border-radius:50%;object-fit:cover;flex:none" onerror="this.remove()">` : "") +
        `<p class="bbap-with" style="margin:0;font-size:17px;line-height:1.45">You are applying to work with <b>${esc(d.coach.name)}</b>, who will be your coach.</p>`;
      box.prepend(top);
    }).catch(() => { link = ""; loadCoaches(); });
  } else loadCoaches();

  const say = (message, ok) => {
    const note = $("note");
    note.textContent = message;
    note.className = "l1-form__note bbap-note" + (ok ? " l1-form__note--ok bbap-ok" : "");
  };

  const btn = $("send");
  btn.addEventListener("click", async () => {
    const tidy = (k) => $(k).value.replace(/\s+/g, " ").trim();
    const first = tidy("first"), last = tidy("last"), email = $("email").value.trim();
    const miss = (k, text) => { say(text, false); $(k).focus(); return true; };
    if (!first && miss("first", "Please add your first name.")) return;
    if (!last && miss("last", "Please add your surname.")) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && miss("email", "Please enter a valid email address.")) return;
    if (!$("country").value && miss("country", "Please choose your country.")) return;
    if (!$("for").value && miss("for", "Please choose what you are training for.")) return;
    if (!$("sessions").value && miss("sessions", "Please choose how many sessions a week.")) return;
    if (!tidy("goals") && miss("goals", "Please tell us your goals.")) return;
    if (!$("edu").value && miss("edu", "Please say whether you have attended BirdBox education before.")) return;
    btn.disabled = true;
    say("Sending…", false);
    try {
      const r = await fetch(APPLY, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brand, first_name: first, last_name: last, email,
          country: $("country").value === "ZZ" ? "" : $("country").value,
          training_for: $("for").value,
          sessions_week: $("sessions").value,
          training_years: tidy("years"),
          goals: $("goals").value.trim(),
          kit: $("kit").value.trim(),
          injuries: $("injuries").value.trim(),
          education: $("edu").value === "yes" ? (tidy("eduwhich") || "Yes") : "",
          coach_id: link ? "" : ($("coach")?.value || ""),
          coach_link: link || "",
          website: $("website").value || "",
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) throw new Error(d.error || "Something went wrong. Please try again in a moment.");
      say("Thanks, your application is in. Check your email: we have sent you a confirmation.", true);
      for (const k of ["years", "goals", "kit", "injuries", "eduwhich"]) $(k).value = "";
      if (opts.onSent) opts.onSent();
    } catch (e) {
      say(e.message, false);
      btn.disabled = false;
    }
  });
}

// "From €99 a month" in the visitor's own currency, on a page that has a
// place for it (the TCC one-to-one page; Nathan, 3 Dec 2026)
const fromBox = document.querySelector("[data-o2o-from]");
if (fromBox) {
  fetch("/.netlify/functions/programming-shop").then((r) => r.json()).then((shop) => {
    const t = (shop.courses || []).flatMap((c) => c.one_to_one || []).find((x) => x.from != null);
    if (!t) return;
    const price = new Intl.NumberFormat(window.BB_LANG || "en-IE", { style: "currency", currency: String(t.currency).toUpperCase(),
      minimumFractionDigits: t.from % 100 ? 2 : 0 }).format(t.from / 100);
    fromBox.innerHTML = `<b>From ${esc(price)}</b> per month, VAT included. Your coach sets your price after your call.`;
    fromBox.hidden = false;
  }).catch(() => { /* the page reads fine without it */ });
}

// the programming pages: fill their Apply box
const section = document.getElementById("apply");
const pageBox = section && section.querySelector("[data-apply-form]");
if (pageBox) mountApplyForm(pageBox, { brand: section.dataset.brand || "tgc", buttonClass: section.dataset.button || "tcc-cta" });
