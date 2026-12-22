// netlify/lib/coach-card-layout.js
//
// A Trainer Directory coach's share card: the picture WhatsApp, iMessage
// and Facebook show when someone shares a coach's page. Plain JavaScript
// with no imports, because two different runtimes use it:
//
//   - functions/coach-cards-background.mjs (Node) draws each card ONCE,
//     when a listing changes, and stores it in the "directory" bucket at
//     cards/<slug>-<version>.png
//   - edge-functions/coach-card.js and share-meta.js (Deno) only work out
//     the version, to find the stored file and to put it in og:image.
//
// Until 22 Dec 2026 the edge function drew the card live on every share.
// That kept timing out (about 26 seconds, then an error), so every share
// risked a missing picture and the hourly health check kept failing.
// Now nothing is drawn while someone waits.
//
// The version is a short hash of everything drawn on the card, so a new
// photo, name, gym or course gives a new file and a new address, and link
// previews cached by WhatsApp or Facebook are not stuck on the old card.

const BLUE = "#4FA8DE", BLUE_TEXT = "#6FB9E8";

// What goes on the card, from a coach as directory-public returns them.
export function cardInputs(coach) {
  const level = (c) => `${String(c.brand || "").toUpperCase()}${c.level ? " LEVEL " + String(c.level).replace(/\D/g, "") : ""}`;
  const chips = [...new Set((coach.courses || []).filter((c) => c.brand).map(level))];
  const where = [coach.city, countryName(coach.country)].filter(Boolean).join(", ");
  return {
    name: coach.name || "BirdBox coach",
    line1: coach.headline || coach.gym || "",
    line2: [coach.headline && coach.gym ? coach.gym : null, where].filter(Boolean).join(" · "),
    chips,
    photo: coach.photo || null,
  };
}

// Bump when the layout itself changes, so every card is drawn again.
const LAYOUT = "1";

export function cardVersion(coach) {
  const i = cardInputs(coach);
  return shortHash([LAYOUT, i.name, i.line1, i.line2, i.chips.join("|"), i.photo || ""].join("\n"));
}

export function cardFile(slug, version) {
  return `cards/${slug}-${version}.png`;
}

// Only JPEG and PNG photos can be drawn (not WebP or HEIC). Coaches with
// no photo, or another format, keep the general Trainer Directory picture.
export function canDraw(coach) {
  return !!coach.photo && /\.(jpe?g|png)(\?|$)/i.test(coach.photo);
}

export function shortHash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function countryName(code) {
  if (!code || String(code).length !== 2) return code || "";
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(String(code).toUpperCase()) || code; } catch { return code; }
}

// The layout, as plain elements (the same as the mock-up Nathan approved).
// photo and bird are data: URIs.
export function card({ name, line1, line2, chips, photo, bird }) {
  const h = (type, style, children, extra) => ({ type, props: { style, children, ...(extra || {}) } });
  return h("div", { width: 1200, height: 630, display: "flex", background: "#14100F", position: "relative", fontFamily: "Inter" }, [
    h("div", { position: "absolute", left: 0, top: 0, bottom: 0, width: 12, background: BLUE }),
    h("div", { display: "flex", alignItems: "center", paddingLeft: 86, paddingRight: 80, width: "100%" }, [
      h("img", { width: 400, height: 400, objectFit: "cover", border: "1px solid #342F31" }, undefined, { src: photo, width: 400, height: 400 }),
      h("div", { display: "flex", flexDirection: "column", marginLeft: 64, flex: 1, height: 470, justifyContent: "space-between" }, [
        h("div", { display: "flex", alignItems: "center" }, [
          h("img", { height: 64 }, undefined, { src: bird, height: 64, width: 57 }),
          h("div", { color: BLUE_TEXT, fontSize: 19, letterSpacing: 3, marginLeft: 18, fontWeight: 800 }, "BIRDBOX TRAINER DIRECTORY"),
        ]),
        h("div", { display: "flex", flexDirection: "column" }, [
          h("div", { color: "#F4F1EE", fontSize: name.length > 20 ? 52 : 62, fontWeight: 800, lineHeight: 1.02, letterSpacing: -0.8 }, name.toUpperCase()),
          line1 ? h("div", { color: BLUE_TEXT, fontSize: 25, marginTop: 18, lineHeight: 1.3, fontWeight: 400 }, line1) : null,
          line2 ? h("div", { color: "#ADA6A8", fontSize: 21, marginTop: 8 }, line2) : null,
          chips.length
            ? h("div", { display: "flex", flexWrap: "wrap", marginTop: 26 }, chips.slice(0, 4).map((label) =>
                h("div", { display: "flex", color: "#ADA6A8", border: "1px solid #4a4345", padding: "7px 13px", fontSize: 16, fontWeight: 800, letterSpacing: 1.6, marginRight: 10, marginBottom: 10 }, label)))
            : null,
        ].filter(Boolean)),
        h("div", { color: "#8A8385", fontSize: 19, letterSpacing: 1 }, "birdboxcoaching.com/trainer-directory"),
      ]),
    ]),
  ]);
}
