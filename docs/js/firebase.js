import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getFirestore, connectFirestoreEmulator } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getFunctions, connectFunctionsEmulator } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js";
import { firebaseConfig, FUNCTIONS_REGION } from "./config.js";

// Local testing against the Firebase emulators (no real data touched):
// run `firebase emulators:start --project demo-mt-rsvp`, then open the page on localhost with ?emulator=1
export const USE_EMULATOR = ["localhost", "127.0.0.1"].includes(location.hostname)
  && (new URLSearchParams(location.search).has("emulator") || sessionStorage.getItem("emulator") === "1");

export const app = initializeApp(USE_EMULATOR
  ? { ...firebaseConfig, projectId: "demo-mt-rsvp", storageBucket: "demo-mt-rsvp.appspot.com" }
  : firebaseConfig);
export const db = getFirestore(app);
export const functions = getFunctions(app, FUNCTIONS_REGION);

if (USE_EMULATOR) {
  sessionStorage.setItem("emulator", "1");
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
  console.info("Using Firebase emulators (demo-mt-rsvp)");
}
