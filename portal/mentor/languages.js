// portal/mentor/languages.js
//
// Call languages for BirdBox Mentorship transcription (Nathan, 3 Dec 2026).
// Whereby fixes the transcription language when the room is made, so the
// mentor picks it when they press Start call. Codes are Whereby's.
// cheap = Whereby's lower price ($0.0065 per person per minute, checked
// 3 Dec 2026); the others are $0.024. Shared by the portal and the server.

export const CALL_LANGUAGES = [
  { code: "en", name: "English", cheap: true },
  { code: "de", name: "German", cheap: true },
  { code: "es", name: "Spanish", cheap: true },
  { code: "fr", name: "French", cheap: true },
  { code: "it", name: "Italian", cheap: true },
  { code: "pt", name: "Portuguese", cheap: true },
  { code: "pt-BR", name: "Portuguese (Brazil)" },
  { code: "nl", name: "Dutch" },
  { code: "pl", name: "Polish" },
  { code: "da", name: "Danish" },
  { code: "sv", name: "Swedish" },
  { code: "no", name: "Norwegian" },
  { code: "fi", name: "Finnish" },
  { code: "cs", name: "Czech" },
  { code: "sk", name: "Slovak" },
  { code: "ro", name: "Romanian" },
  { code: "el", name: "Greek" },
  { code: "ca", name: "Catalan" },
  { code: "lv", name: "Latvian" },
  { code: "uk", name: "Ukrainian" },
  { code: "ru", name: "Russian" },
  { code: "ja", name: "Japanese" },
  { code: "ko", name: "Korean" },
  { code: "zh", name: "Chinese (Simplified)" },
  { code: "zh-TW", name: "Chinese (Traditional)" },
  { code: "hi", name: "Hindi" },
  { code: "id", name: "Indonesian" },
  { code: "ms", name: "Malay" },
  { code: "th", name: "Thai" },
  { code: "vi", name: "Vietnamese" },
];
export const languageName = (code) => CALL_LANGUAGES.find((l) => l.code === code)?.name || code;
export const isCallLanguage = (code) => CALL_LANGUAGES.some((l) => l.code === code);
