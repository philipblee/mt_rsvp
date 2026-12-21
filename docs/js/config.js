// Public Firebase web config. Safe to commit: access is controlled by
// Firebase Auth + security rules, not by hiding this.
export const firebaseConfig = {
  apiKey: "AIzaSyBB4HrpEX-kyR702pPvZhvnf9YiseU-dSQ",
  authDomain: "mt-rsvp-a5e2b.firebaseapp.com",
  projectId: "mt-rsvp-a5e2b",
  storageBucket: "mt-rsvp-a5e2b.firebasestorage.app",
  messagingSenderId: "313505349824",
  appId: "1:313505349824:web:e1182a3fb500153d40ad25",
};

export const FUNCTIONS_REGION = "us-central1";

// Shown in the page footers. Bump with every release so you can tell the new version is live.
export const VERSION = "v1.39 · Dec 21, 2026";

// Defaults. Site name and party size cap can be changed in Admin > Settings.
export const DEFAULTS = {
  siteName: "Philip Lee's Music Program",
  siteUrl: "https://philipblee.github.io/mt_rsvp/", // used for invite links
  partySizeMax: 4,
  location: "Millennium Tower, 1 Franklin Street, Boston",
  zoomOffsetMin: 30, // Zoom/program starts this long after doors
  defaultLengthMin: 120, // used for calendar end time when no end is set
  // v1.38: program series. Names can be changed in Admin > Settings.
  seriesNames: { music: "MT Music Program", special: "MT Special Programs" },
};

// Series label for an event ("music" unless the event says "special").
export function seriesKey(e) { return e && e.series === "special" ? "special" : "music"; }
export function seriesName(key, settings) {
  const names = (settings && settings.seriesNames) || {};
  return String(names[key] || "").trim() || DEFAULTS.seriesNames[key] || DEFAULTS.seriesNames.music;
}
