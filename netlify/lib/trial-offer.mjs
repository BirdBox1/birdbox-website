// The two-week programming trial, offered at the end of the online course
// welcome emails (Nathan, 24 Dec 2026). Plain-text lines, each with a
// translation in /i18n. Left out for anyone who has had programming with us.
// The booking confirmation has its own box, in stripe-webhook.mjs.
import { learnerHistory } from "./learner-history.mjs";

const SITE_URL = process.env.SITE_URL || process.env.URL || "https://birdboxcoaching.com";

export async function trialLines(email) {
  try {
    if ((await learnerHistory(email)).programming) return [];
  } catch (err) {
    // never hold up the welcome email for this
    console.error("trial offer: could not look up", email, err);
  }
  return [
    "Train with us free for two weeks",
    "",
    "Alongside your course, try two weeks of our gymnastics programming. You follow the same sessions as our members, with demo videos to help you, and you choose the level that suits you each day.",
    "",
    "You can also ask our coaches questions, share your training videos for feedback and join the weekly group call.",
    "",
    "No card needed, and nothing is charged when the two weeks end.",
    "",
    "Start my two free weeks:",
    SITE_URL + "/tgc/trial/",
    "",
  ];
}
