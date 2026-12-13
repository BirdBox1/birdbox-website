// The path down a TGC portfolio page (13 Dec 2026), styled in portfolio.css.
// Every panel with something to fill in becomes a numbered step on a line:
// finished steps turn into a green tick, the first unfinished one is "You are here",
// and the steps after it sit back until the learner reaches them.
// Not used on reflect.html, which has its own 1-2-3 steps.
(function () {
  document.body.classList.add("path");

  const visible = (el) => el.offsetParent !== null;
  const filled = (el) => String(el.value || "").trim() !== "";

  // "1. My workout" → "My workout": the circle carries the number
  function stripNumber(h) {
    if (h.dataset.stripped) return;
    h.dataset.stripped = "1";
    const t = [...h.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    if (t) t.textContent = t.textContent.replace(/^\s*\d+\.\s*/, "");
  }

  function isDone(p) {
    const texts = [...p.querySelectorAll("textarea, input[type=text]")].filter(visible);
    if (texts.length) return texts.every(filled);
    // no writing boxes: done once a choice is made
    return !!p.querySelector("input[type=radio]:checked, input[type=checkbox]:checked, button.on, .on")
      || [...p.querySelectorAll("select, input[type=number], input[type=date]")].some((x) => visible(x) && filled(x));
  }

  function update() {
    const sec = [...document.querySelectorAll("main > section")].find((s) => !s.classList.contains("hidden"));
    document.querySelectorAll(".panel.step").forEach((p) => { if (!sec || !sec.contains(p) || !visible(p)) p.classList.remove("step", "now", "done", "later", "last"); });
    if (!sec) return;
    const steps = [...sec.querySelectorAll(".panel")].filter((p) => visible(p) && p.querySelector("h2, h3")
      && p.querySelector("textarea, input, select, button"));
    let cur = -1;
    steps.forEach((p, i) => {
      p.classList.add("step");
      p.classList.toggle("last", i === steps.length - 1);
      let n = p.querySelector(":scope > .stepn");
      if (!n) { n = document.createElement("span"); n.className = "stepn"; n.setAttribute("aria-hidden", "true"); p.prepend(n); }
      if (n.textContent !== String(i + 1)) n.textContent = i + 1;
      const h = p.querySelector("h2, h3"); stripNumber(h);
      const d = isDone(p);
      if (!d && cur < 0) cur = i;
      p.classList.toggle("done", d && cur !== i);
    });
    steps.forEach((p, i) => {
      p.classList.toggle("now", i === cur);
      p.classList.toggle("later", cur >= 0 && i > cur);
      const h = p.querySelector("h2, h3"), tag = p.querySelector(".here");
      if (i === cur && !tag) { const s = document.createElement("span"); s.className = "here"; s.textContent = "You are here"; h.appendChild(s); }
      if (i !== cur && tag) tag.remove();
    });
  }

  let t = null;
  const soon = () => { clearTimeout(t); t = setTimeout(update, 50); };
  document.addEventListener("input", soon);
  document.addEventListener("change", soon);
  document.addEventListener("click", soon);
  setInterval(update, 1000); // pages re-draw parts of themselves and show/hide sections
  update();
})();
