import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut, connectAuthEmulator,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, query, where,
  onSnapshot, serverTimestamp, Timestamp, writeBatch, arrayUnion, arrayRemove,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  getStorage, ref as sref, uploadBytes, uploadBytesResumable, getDownloadURL, deleteObject, connectStorageEmulator,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js";
import { app, db, functions, USE_EMULATOR } from "./firebase.js";
import { DEFAULTS, VERSION, seriesKey, seriesName } from "./config.js";
import { h, clear, fmtPhone } from "./dom.js";
import { renderMd } from "./md.js";
import { etInputToDate, dateToEtInput, toDate, fmtShortDate } from "./time.js";
import { parseEventPaste } from "./importText.js";

const auth = getAuth(app);
const storage = getStorage(app);
if (USE_EMULATOR) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectStorageEmulator(storage, "127.0.0.1", 9199);
  window.__testAuth = auth; // lets local tests sign in without a popup
}
const root = document.getElementById("admin-app");
document.body.append(h("p", { class: "version-tag" }, VERSION));
const nav = document.getElementById("nav");
const signoutBtn = document.getElementById("signout");

let user = null;
let settings = { ...DEFAULTS, replyTo: "" };
let eventsCache = [];
let unsubRsvps = null;

signoutBtn.addEventListener("click", () => signOut(auth));
nav.addEventListener("click", (e) => {
  const t = e.target.closest("[data-tab]");
  if (t) go(t.dataset.tab);
});

onAuthStateChanged(auth, async (u) => {
  user = u;
  stopRsvpListener();
  if (!u) return showSignIn();
  const isAdmin = await getDoc(doc(db, "admins", u.uid)).then((s) => s.exists()).catch(() => false);
  if (!isAdmin) {
    const isViewer = await getDoc(doc(db, "viewers", u.uid)).then((s) => s.exists()).catch(() => false);
    return isViewer ? showViewer() : showNotAuthorized(u);
  }
  nav.hidden = false;
  signoutBtn.hidden = false;
  try {
    const s = await getDoc(doc(db, "settings", "site"));
    if (s.exists()) settings = { ...settings, ...s.data() };
  } catch { /* defaults */ }
  go("events");
});

function showSignIn() {
  nav.hidden = true; signoutBtn.hidden = true;
  const btn = h("button", { class: "btn primary big" }, "Sign in with Google");
  const err = h("p", { class: "error" });
  btn.addEventListener("click", async () => {
    try { await signInWithPopup(auth, new GoogleAuthProvider()); } catch (e) { err.textContent = e.message; }
  });
  clear(root).append(h("div", { class: "panel" }, h("h2", {}, "Admin sign-in"), btn, err));
}

function showNotAuthorized(u) {
  nav.hidden = true; signoutBtn.hidden = false;
  const copy = h("button", { class: "btn small" }, "Copy UID");
  copy.addEventListener("click", () => navigator.clipboard.writeText(u.uid).then(() => (copy.textContent = "Copied")));
  clear(root).append(h("div", { class: "panel" },
    h("h2", {}, "Not authorized"),
    h("p", {}, `Signed in as ${u.email}, but this account isn't an admin yet.`),
    h("p", { class: "small" }, "For view-only access (for example the concierge), send this code to Philip. He adds it in Admin → Settings → View-only access."),
    h("p", { class: "small muted" }, "For full admin: Firebase console → Firestore → collection ", h("code", {}, "admins"),
      " → Add document with this ID, and one field name (string)."),
    h("p", {}, h("code", {}, u.uid), " ", copy),
  ));
}

function go(tab) {
  stopRsvpListener();
  nav.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  if (tab === "events") return showEventList();
  if (tab === "people") return showPeople();
  if (tab === "settings") return showSettings();
}

function stopRsvpListener() {
  if (unsubRsvps) { unsubRsvps(); unsubRsvps = null; }
  if (typeof unsubDeclines === "function") { unsubDeclines(); unsubDeclines = null; }
}

// ---------------- Events list ----------------

async function loadEvents() {
  const snap = await getDocs(collection(db, "events"));
  eventsCache = snap.docs.map((d) => ({ id: d.id, ...d.data(), startsAt: toDate(d.data().startsAt) }))
    .sort((a, b) => (b.startsAt || 0) - (a.startsAt || 0));
  return eventsCache;
}

async function showEventList() {
  clear(root).append(h("p", { class: "muted" }, "Loading events…"));
  const events = await loadEvents();
  const newBtn = h("button", { class: "btn primary" }, "+ New event");
  newBtn.addEventListener("click", () => showEvent(null));
  const pastBtn = h("button", { class: "btn" }, "+ Add past event");
  pastBtn.addEventListener("click", () => showEvent(null, { past: true }));
  const statsBox = h("div", {});
  const statsBtn = h("button", { class: "btn" }, "Show stats");
  statsBtn.addEventListener("click", async () => {
    if (statsBox.firstChild) { clear(statsBox); statsBtn.textContent = "Show stats"; return; }
    statsBtn.disabled = true;
    try { clear(statsBox).append(await showStats(events)); statsBtn.textContent = "Hide stats"; }
    catch (e) { clear(statsBox).append(h("p", { class: "small error" }, e.message)); }
    statsBtn.disabled = false;
  });

  const list = h("ul", { class: "event-list" });
  events.forEach((e) => {
    const li = h("li", {},
      h("span", { class: "when" }, e.startsAt ? fmtShortDate(e.startsAt) : "—"),
      h("span", { class: "ttl" }, e.title || "(untitled)"),
      seriesKey(e) === "special" ? h("span", { class: "pill series" }, seriesName("special", settings)) : null,
      h("span", { class: "pill " + (e.status === "published" ? "pub" : "draft") }, e.status === "published" ? "Published" : "Draft"),
      e.rsvpsOpen ? h("span", { class: "pill" }, "RSVPs open") : null,
    );
    li.addEventListener("click", () => showEvent(e.id));
    list.append(li);
  });
  clear(root).append(h("div", { class: "panel" },
    h("div", { class: "btn-row" }, newBtn, pastBtn, statsBtn),
    statsBox,
    events.length ? list : h("p", { class: "muted" }, "No events yet. Create one, or import from Meetup."),
  ));
}

// Show stats: one row per show, same counting as the RSVPs & attendance box on each event (in person).
async function showStats(events) {
  const [rs, ps, ds] = await Promise.all([getDocs(collection(db, "rsvps")), getDocs(collection(db, "people")), getDocs(collection(db, "declines")).catch(() => ({ docs: [] }))]);
  const declinedN = new Map();
  ds.docs.forEach((d) => declinedN.set(d.data().eventId, (declinedN.get(d.data().eventId) || 0) + 1));
  const byEv = new Map();
  rs.docs.forEach((d) => { const r = { ...d.data(), source: srcOf(d.data()) }; if (!byEv.has(r.eventId)) byEv.set(r.eventId, []); byEv.get(r.eventId).push(r); });
  const ticked = new Map();
  ps.docs.forEach((d) => (d.data().attendedEvents || []).forEach((id) => ticked.set(id, (ticked.get(id) || 0) + 1)));
  const size = (r) => Number(r.partySize) || 1;
  const sum = (arr) => arr.reduce((n, r) => n + size(r), 0);
  const now = Date.now();
  const evs = events.filter((e) => e.startsAt && (e.status === "published" || e.happened)).sort((a, b) => b.startsAt - a.startsAt);
  // Raw totals in people, in person only. Came = Booked - Cancelled - No-shows + Extra - Fewer + Walk-ins.
  const stats = evs.map((e) => {
    const all = (byEv.get(e.id) || []).filter((r) => r.mode !== "zoom");
    const booked = all.filter((r) => r.source !== "walk-in");
    const rsvps = booked.filter((r) => !r.cancelled);
    const came = all.filter((r) => !r.cancelled).reduce((n, r) => n + cameN(r), 0);
    const diffs = rsvps.filter((r) => r.attended).map((r) => cameN(r) - size(r));
    const st = {
      e, has: all.length > 0, started: e.startsAt.getTime() < now,
      booked: sum(booked), cancelled: sum(booked.filter((r) => r.cancelled)), rsvpd: sum(rsvps),
      noShows: sum(rsvps.filter((r) => !r.attended)),
      extra: diffs.filter((d) => d > 0).reduce((n, d) => n + d, 0),
      fewer: -diffs.filter((d) => d < 0).reduce((n, d) => n + d, 0),
      walkIns: sum(all.filter((r) => r.source === "walk-in" && !r.cancelled)),
      came, ticked: ticked.get(e.id) || 0, declined: declinedN.get(e.id) || 0,
      room: e.finalAttendance != null ? (e.finalAttendanceHigh ? `${e.finalAttendance}–${e.finalAttendanceHigh}` : e.finalAttendance) : null,
    };
    st.multiplier = st.has && st.started && st.booked ? (st.came / st.booked).toFixed(2) : null;
    st.rate = st.has && st.started && st.rsvpd ? Math.round((st.came / st.rsvpd) * 100) + "%" : null;
    return st;
  });
  const td = (v, cls) => h("td", cls ? { class: cls } : {}, v == null ? "—" : String(v));
  const after = (st, v) => (st.has && st.started ? v : null);
  // v1.38: filter by series.
  const seriesSel = h("select", { class: "series-filter" },
    h("option", { value: "all" }, "All series"),
    h("option", { value: "music" }, seriesName("music", settings)),
    h("option", { value: "special" }, seriesName("special", settings)));
  const tbody = h("tbody", {});
  const shown = () => stats.filter((st) => seriesSel.value === "all" || seriesKey(st.e) === seriesSel.value);
  const draw = () => {
    const rows = shown().map(rowOf);
    clear(tbody).append(...(rows.length ? rows : [h("tr", {}, h("td", { colspan: heads.length, class: "muted small" }, "No shows yet."))]));
  };
  seriesSel.addEventListener("change", draw);
  const rowOf = (st) => {
    const tr = h("tr", {},
      h("th", {}, h("div", {}, st.e.title || "(untitled)"), h("div", { class: "small muted" }, fmtShortDate(st.e.startsAt))),
      td(st.has ? st.booked : null),
      td(st.has ? st.cancelled : null),
      td(after(st, st.noShows)),
      td(after(st, st.extra ? `+${st.extra}` : 0)),
      td(after(st, st.fewer ? `−${st.fewer}` : 0)),
      td(st.has ? st.walkIns : null),
      td(after(st, st.came), "strong"),
      td(st.multiplier ? `× ${st.multiplier}` : null),
      td(st.rate),
      td(st.room),
      td(st.ticked || (st.started ? 0 : null)),
      td(st.declined || null));
    tr.addEventListener("click", () => showEvent(st.e.id));
    return tr;
  };
  const heads = ["Show", "Booked (RSVPs going in)", "Cancelled", "No-shows", "Extra guests", "Fewer than booked", "Walk-ins", "Came", "Came ÷ booked", "Came ÷ RSVP'd", "Room count", "People ticked", "Can't make it"];
  const dl = h("button", { class: "btn small", type: "button" }, "Download stats (CSV)");
  dl.addEventListener("click", () => {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = shown().map((st) => [st.e.startsAt.toLocaleDateString("en-CA", { timeZone: "America/New_York" }), st.e.title, seriesName(seriesKey(st.e), settings),
      st.has ? st.booked : "", st.has ? st.cancelled : "", after(st, st.noShows) ?? "", after(st, st.extra) ?? "", after(st, st.fewer) ?? "",
      st.has ? st.walkIns : "", after(st, st.came) ?? "", st.multiplier ?? "", st.rate ?? "", st.room ?? "", st.ticked, st.declined].map(q).join(","));
    const csv = "\ufeff" + ["Date,Show,Series,Booked,Cancelled,No-shows,Extra guests,Fewer than booked,Walk-ins,Came,Came per booked,Came per RSVP'd,Room count,People ticked,Can't make it", ...lines].join("\r\n");
    const a = h("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: "show-stats.csv" });
    document.body.append(a); a.click(); a.remove();
  });
  draw();
  return h("div", { class: "grid-wrap stats-wrap" },
    h("div", { class: "inline" }, h("label", { class: "field" }, h("span", { class: "label" }, "Series"), seriesSel)),
    h("table", { class: "headcount stats" },
      h("thead", {}, h("tr", {}, heads.map((t) => h("th", {}, t)))),
      tbody),
    h("p", { class: "small muted" }, "People, in person only. Booked = everyone RSVP'd, including those who later cancelled. Came = Booked − Cancelled − No-shows + Extra guests − Fewer + Walk-ins. Extra and fewer come from the \"came\" number next to ✓ Came on each RSVP. Came ÷ RSVP'd leaves out cancels. People ticked = named People records only. Can't make it = replies with a reason (not counted anywhere else). Tap a show to open it."),
    h("div", { class: "btn-row" }, dl));
}

// ---------------- Event editor + RSVPs ----------------

async function showEvent(id, opts = {}) {
  stopRsvpListener();
  clear(root).append(h("p", { class: "muted" }, "Loading…"));
  let ev = null; let secret = { zoomLink: "" };
  if (id) {
    const s = await getDoc(doc(db, "events", id));
    ev = s.exists() ? { id, ...s.data() } : null;
    const sec = await getDoc(doc(db, "eventSecrets", id));
    if (sec.exists()) secret = sec.data();
  }
  const eventId = id || doc(collection(db, "events")).id;
  const isNew = !id;
  const past = opts.past || (ev && ev.happened);
  ev = ev || {
    title: "", theme: "", description: "", location: DEFAULTS.location, images: [], status: "draft",
    rsvpsOpen: !past, happened: !!past, finalAttendance: null, finalAttendanceHigh: null, recap: "",
  };
  let images = [...(ev.images || [])];

  const back = h("button", { class: "btn small" }, "← All events");
  back.addEventListener("click", () => go("events"));

  // ---- Meetup import
  const meetupUrl = h("input", { placeholder: "https://www.meetup.com/bostonkaraoke/events/…", value: ev.meetupUrl || "" });
  const importBtn = h("button", { class: "btn", type: "button" }, "Import");
  const importMsg = h("p", { class: "small" });
  // Fills the form from an import. d: { title, description, startsAt, endsAt (Date|ms|ISO), imageUrl, meetupUrl, meetupEventId }
  const applyImport = (d) => {
    f.title.value = d.title || f.title.value;
    f.description.value = d.description || f.description.value;
    f.description.dispatchEvent(new Event("input"));
    if (d.startsAt) {
      f.startsAt.value = dateToEtInput(new Date(d.startsAt));
      f.zoomStartsAt.value = dateToEtInput(new Date(new Date(d.startsAt).getTime() + DEFAULTS.zoomOffsetMin * 60000));
    }
    if (d.endsAt) f.endsAt.value = dateToEtInput(new Date(d.endsAt));
    if (d.imageUrl && !images.some((i) => i.url === d.imageUrl)) {
      images.forEach((i) => (i.isCover = false));
      images.unshift({ url: d.imageUrl, caption: null, isCover: true, sortOrder: 0 });
      renderImages();
    }
    if (d.meetupEventId) meetupState = { meetupUrl: d.meetupUrl, meetupEventId: d.meetupEventId };
    return d.meetupEventId ? eventsCache.find((x) => x.meetupEventId === d.meetupEventId && x.id !== eventId) : null;
  };
  importBtn.addEventListener("click", async () => {
    importMsg.textContent = "Importing…"; importMsg.className = "small muted";
    try {
      const res = await httpsCallable(functions, "importMeetupEvent")({ url: meetupUrl.value.trim() });
      const dup = applyImport(res.data);
      importMsg.className = dup ? "small error" : "small ok-note";
      importMsg.textContent = dup
        ? `Imported, but "${dup.title}" already uses this Meetup event. Saving will create a second copy.`
        : "Imported. Check the location, trim Meetup-only text (Venmo, 'RSVP on Meetup'), then save.";
    } catch (e) {
      importMsg.className = "small error";
      importMsg.textContent = `Import failed: ${e.message}. For a Meetup draft, use "Paste text or open a saved page" below.`;
    }
  });

  // ---- v1.36: import from pasted text or a saved page (for Meetup drafts, which only organizers can see)
  const pasteTa = h("textarea", { rows: 8, placeholder: "On the Meetup draft page: Ctrl+A, Ctrl+C, then paste here. Or type: title on the first line, then the date and time (e.g. Saturday, January 16, 2027 6:30 PM to 9:00 PM), then the description." });
  const pasteBtn = h("button", { class: "btn", type: "button" }, "Fill in from text");
  const pageFile = h("input", { type: "file", accept: ".html,.htm,.mhtml,.mht,.txt,text/html,text/plain" });
  const pasteMsg = h("p", { class: "small" });
  const runPaste = (raw, from) => {
    if (!String(raw || "").trim()) { pasteMsg.className = "small error"; pasteMsg.textContent = "Nothing to read. Paste the text first."; return; }
    const d = parseEventPaste(raw);
    if (!d.title && !d.description && !d.startsAt) { pasteMsg.className = "small error"; pasteMsg.textContent = `Couldn't find event details in ${from}.`; return; }
    const dup = applyImport(d);
    const found = [d.title && "title", d.description && "description", d.startsAt && "date and time", d.endsAt && "end time"].filter(Boolean);
    const notes = [];
    if (!d.startsAt) notes.push(d.dateOnly ? `Found the date (${d.dateOnly}) but no time, so the date wasn't filled in. Set Doors open by hand.` : "No date found, so the date fields were left as they were. Set them when the date is confirmed.");
    if (dup) notes.push(`"${dup.title}" already uses this Meetup event. Saving will create a second copy.`);
    notes.push("Add the cover photo by hand. Check the title and trim the description, then save.");
    pasteMsg.className = dup || !d.startsAt ? "small error" : "small ok-note";
    pasteMsg.textContent = `Filled in from ${from}: ${found.join(", ") || "nothing"}. ${notes.join(" ")}`;
  };
  pasteBtn.addEventListener("click", () => runPaste(pasteTa.value, "the pasted text"));
  pageFile.addEventListener("change", async () => {
    const file = pageFile.files && pageFile.files[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { pasteMsg.className = "small error"; pasteMsg.textContent = "That file is too big (over 20 MB)."; return; }
    runPaste(await file.text(), file.name);
    pageFile.value = "";
  });
  const pastePanel = h("details", {},
    h("summary", { style: { cursor: "pointer" } }, "No public link yet (Meetup draft)? Paste text or open a saved page"),
    h("p", { class: "small muted" }, "Paste the draft's text below, or on the Meetup draft page press Ctrl+S, save it, and choose the saved file here. It's read only inside this page. The title, description, date and time are filled in; the cover photo isn't."),
    pasteTa,
    h("div", { class: "inline" }, pasteBtn, lbl("Or open a saved page (.html, .mhtml, .txt)", pageFile)),
    pasteMsg);
  let meetupState = { meetupUrl: ev.meetupUrl || null, meetupEventId: ev.meetupEventId || null };

  // ---- Fields
  const f = {
    title: h("input", { value: ev.title || "", required: true, maxlength: 140 }),
    theme: h("input", { value: ev.theme || "", maxlength: 140, placeholder: "e.g. Elvis tribute" }),
    series: h("select", {},
      h("option", { value: "music", selected: seriesKey(ev) === "music" }, seriesName("music", settings)),
      h("option", { value: "special", selected: seriesKey(ev) === "special" }, seriesName("special", settings))),
    startsAt: h("input", { type: "datetime-local", value: dateToEtInput(toDate(ev.startsAt)) }),
    zoomStartsAt: h("input", { type: "datetime-local", value: dateToEtInput(toDate(ev.zoomStartsAt)) }),
    endsAt: h("input", { type: "datetime-local", value: dateToEtInput(toDate(ev.endsAt)) }),
    location: h("input", { value: ev.location || DEFAULTS.location }),
    description: h("textarea", {}, ev.description || ""),
    recap: h("textarea", { style: { minHeight: "70px" }, placeholder: "Optional. One short paragraph shown on the past event." }, ev.recap || ""),
    zoomLink: h("input", { value: secret.zoomLink || "", placeholder: "https://us02web.zoom.us/j/…", autocomplete: "off" }),
    rsvpsOpen: h("input", { type: "checkbox", checked: !!ev.rsvpsOpen }),
    published: h("input", { type: "checkbox", checked: ev.status === "published" }),
    happened: h("input", { type: "checkbox", checked: !!ev.happened }),
    finalAttendance: h("input", { type: "number", min: 0, value: ev.finalAttendance ?? "" }),
    finalAttendanceHigh: h("input", { type: "number", min: 0, value: ev.finalAttendanceHigh ?? "", placeholder: "optional, for a range" }),
  };
  // Keep Zoom start = doors + 30 if it was at the default.
  let lastDoors = f.startsAt.value;
  f.startsAt.addEventListener("change", () => {
    const prevDoors = etInputToDate(lastDoors);
    const zoom = etInputToDate(f.zoomStartsAt.value);
    const wasDefault = !zoom || (prevDoors && zoom.getTime() - prevDoors.getTime() === DEFAULTS.zoomOffsetMin * 60000);
    const doors = etInputToDate(f.startsAt.value);
    if (wasDefault && doors) f.zoomStartsAt.value = dateToEtInput(new Date(doors.getTime() + DEFAULTS.zoomOffsetMin * 60000));
    lastDoors = f.startsAt.value;
  });

  // ---- Images
  const imgWrap = h("div", { class: "images" });
  const fileInput = h("input", { type: "file", accept: "image/*", multiple: true });
  fileInput.style.display = "none";
  // v1.39: a clear button instead of the bare browser file picker.
  const imgPick = h("button", { class: "btn", type: "button" }, "Upload cover photo");
  imgPick.addEventListener("click", () => fileInput.click());
  const uploadMsg = h("p", { class: "small muted" });
  // For an existing event, photo changes save right away, so a replaced flyer can't be lost by forgetting "Save".
  async function persistImages(note) {
    images.forEach((im, i) => (im.sortOrder = i));
    if (images.length && !images.some((x) => x.isCover)) images[0].isCover = true;
    if (isNew) { uploadMsg.textContent = `${note} It will be saved when you create the event.`; return; }
    const cover = images.find((x) => x.isCover);
    try {
      await updateDoc(doc(db, "events", eventId), { images, imageUrl: cover ? cover.url : null, updatedAt: serverTimestamp() });
      uploadMsg.className = "small ok-note"; uploadMsg.textContent = `${note} Saved. The site shows it right away.`;
    } catch (e) { uploadMsg.className = "small error"; uploadMsg.textContent = `Couldn't save the photo change: ${e.message}`; }
  }
  function renderImages() {
    clear(imgWrap);
    imgPick.textContent = images.length ? "Add more photos" : "Upload cover photo";
    images.forEach((im, i) => {
      const cover = h("label", { class: "check small" }, h("input", { type: "radio", name: "cover", checked: !!im.isCover }), "Cover");
      cover.querySelector("input").addEventListener("change", () => { images.forEach((x, j) => (x.isCover = j === i)); persistImages("Cover photo changed."); });
      const cap = h("input", { value: im.caption || "", placeholder: "Caption" });
      cap.addEventListener("input", () => (im.caption = cap.value || null));
      const del = h("button", { class: "btn small danger", type: "button" }, "Remove");
      del.addEventListener("click", () => {
        images.splice(i, 1);
        if (images.length && !images.some((x) => x.isCover)) images[0].isCover = true;
        renderImages();
        persistImages("Photo removed.");
      });
      imgWrap.append(h("div", { class: "img-item" }, h("img", { src: im.url, alt: "" }), cover, cap, del));
    });
  }
  renderImages();
  fileInput.addEventListener("change", async () => {
    const files = [...fileInput.files];
    for (const [n, file] of files.entries()) {
      uploadMsg.className = "small muted"; uploadMsg.textContent = `Uploading ${n + 1} of ${files.length}…`;
      try {
        const blob = await shrink(file, 1600);
        const path = `event-images/${eventId}/${Date.now()}-${file.name.replace(/[^\w.-]/g, "_")}`;
        const r = sref(storage, path);
        await uploadBytes(r, blob, { contentType: blob.type || file.type });
        const url = await getDownloadURL(r);
        images.push({ url, caption: null, isCover: !images.some((x) => x.isCover), sortOrder: images.length });
      } catch (e) { uploadMsg.textContent = `Upload failed: ${e.message}`; return; }
    }
    fileInput.value = "";
    renderImages();
    await persistImages(files.length > 1 ? "Photos uploaded." : "Photo uploaded.");
  });

  // ---- v1.37: preview clip (one short video or audio file per event, stored in Firebase Storage)
  let preview = ev.preview && ev.preview.url ? { ...ev.preview } : null;
  const previewBox = h("div", { class: "preview-admin" });
  const previewFile = h("input", { type: "file", accept: "video/*,audio/*,.mp4,.m4v,.mov,.webm,.mp3,.m4a,.aac,.wav,.ogg" });
  const previewPick = h("button", { class: "btn", type: "button" }, "Upload preview");
  previewPick.addEventListener("click", () => previewFile.click());
  previewFile.style.display = "none";
  const previewMsg = h("p", { class: "small muted" });
  const previewNote = (cls, txt) => { previewMsg.className = cls; previewMsg.textContent = txt; };
  const removeStored = async (p) => { if (p && p.path) await deleteObject(sref(storage, p.path)).catch(() => {}); };
  // For an existing event, preview changes save right away (like photos).
  async function persistPreview(note) {
    if (isNew) { previewNote("small muted", `${note} It will be saved when you create the event.`); return true; }
    try {
      await updateDoc(doc(db, "events", eventId), { preview: preview || null, updatedAt: serverTimestamp() });
      previewNote("small ok-note", `${note} Saved. The site shows it right away.`);
      return true;
    } catch (e) { previewNote("small error", `Couldn't save the preview change: ${e.message}`); return false; }
  }
  function renderPreview() {
    clear(previewBox);
    previewPick.textContent = preview ? "Replace preview" : "Upload preview";
    if (!preview) { previewBox.append(h("p", { class: "small muted" }, "No preview yet.")); return; }
    const player = preview.kind === "audio"
      ? h("audio", { src: preview.url, controls: true, preload: "metadata" })
      : h("video", { src: preview.url, controls: true, preload: "metadata", playsinline: true });
    const rm = h("button", { class: "btn small danger", type: "button" }, "Remove preview");
    rm.addEventListener("click", async () => {
      if (!confirm("Remove the preview from this event?")) return;
      const old = preview; preview = null; renderPreview();
      if (await persistPreview("Preview removed.")) await removeStored(old);
    });
    const mb = preview.size ? ` · ${(preview.size / 1048576).toFixed(1)} MB` : "";
    previewBox.append(player, h("p", { class: "small muted" }, `${preview.kind === "audio" ? "Audio" : "Video"}: ${preview.name || "clip"}${mb}`), h("div", { class: "btn-row" }, rm));
  }
  renderPreview();
  const PREVIEW_MAX_MB = 200;
  const EXT_TYPES = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg" };
  previewFile.addEventListener("change", async () => {
    const file = previewFile.files && previewFile.files[0];
    previewFile.value = "";
    if (!file) return;
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    const type = /^(video|audio)\//.test(file.type) ? file.type : EXT_TYPES[ext];
    if (!type) return previewNote("small error", "That isn't a video or audio file. Use an MP4 video or an MP3 audio file.");
    if (file.size > PREVIEW_MAX_MB * 1048576) return previewNote("small error", `That file is ${(file.size / 1048576).toFixed(0)} MB. The limit is ${PREVIEW_MAX_MB} MB. Export a shorter or smaller clip.`);
    const kind = type.startsWith("audio/") ? "audio" : "video";
    const path = `event-previews/${eventId}/${Date.now()}-${file.name.replace(/[^\w.-]/g, "_")}`;
    const r = sref(storage, path);
    previewPick.disabled = true;
    try {
      const task = uploadBytesResumable(r, file, { contentType: type, cacheControl: "public, max-age=31536000" });
      await new Promise((res, rej) => task.on("state_changed",
        (s) => previewNote("small muted", `Uploading ${file.name}… ${Math.round((100 * s.bytesTransferred) / (s.totalBytes || 1))}%`), rej, res));
      const url = await getDownloadURL(r);
      const old = preview;
      preview = { url, path, kind, contentType: type, name: file.name, size: file.size };
      renderPreview();
      const warn = type === "video/quicktime" ? " Note: .mov files may not play in every browser. MP4 is safest." : "";
      if (await persistPreview(old ? "Preview replaced." : "Preview uploaded.")) {
        if (old && !isNew) await removeStored(old);
        if (warn) previewMsg.textContent += warn;
      }
      if (isNew && old) await removeStored(old);
    } catch (e) {
      previewNote("small error", `Upload failed: ${e.message}`);
    } finally { previewPick.disabled = false; }
  });

  // ---- Save
  const saveMsg = h("p", { class: "small" });
  const saveBtn = h("button", { class: "btn primary big", type: "button" }, isNew ? "Create event" : "Save changes");
  saveBtn.addEventListener("click", async () => {
    saveMsg.className = "small error";
    const startsAt = etInputToDate(f.startsAt.value);
    if (!f.title.value.trim()) return (saveMsg.textContent = "Title is required.");
    if (!startsAt) return (saveMsg.textContent = "Doors time is required.");
    const zoomStartsAt = etInputToDate(f.zoomStartsAt.value) || new Date(startsAt.getTime() + DEFAULTS.zoomOffsetMin * 60000);
    const endsAt = etInputToDate(f.endsAt.value);
    const zoomLink = f.zoomLink.value.trim();
    if (zoomLink && !/^https:\/\//.test(zoomLink)) return (saveMsg.textContent = "Zoom link should start with https://");
    const fa = f.finalAttendance.value === "" ? null : Number(f.finalAttendance.value);
    const fah = f.finalAttendanceHigh.value === "" ? null : Number(f.finalAttendanceHigh.value);
    images.forEach((im, i) => (im.sortOrder = i));
    if (images.length && !images.some((x) => x.isCover)) images[0].isCover = true;
    const cover = images.find((x) => x.isCover);
    const happened = f.happened.checked;
    const data = {
      title: f.title.value.trim(),
      theme: f.theme.value.trim(),
      series: f.series.value === "special" ? "special" : "music",
      startsAt: Timestamp.fromDate(startsAt),
      zoomStartsAt: Timestamp.fromDate(zoomStartsAt),
      endsAt: endsAt ? Timestamp.fromDate(endsAt) : null,
      location: f.location.value.trim() || DEFAULTS.location,
      description: f.description.value.replace(/\r\n/g, "\n").trim(),
      recap: f.recap.value.trim(),
      images,
      imageUrl: cover ? cover.url : null,
      preview: preview || null,
      zoomEnabled: !!zoomLink && !happened,
      rsvpsOpen: f.rsvpsOpen.checked && !happened,
      happened,
      status: f.published.checked ? "published" : "draft",
      finalAttendance: fa,
      finalAttendanceHigh: fah && fa != null && fah > fa ? fah : null,
      meetupUrl: meetupState.meetupUrl,
      meetupEventId: meetupState.meetupEventId,
      updatedAt: serverTimestamp(),
      ...(isNew ? { createdAt: serverTimestamp(), createdBy: user.uid } : {}),
    };
    saveBtn.disabled = true;
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, "events", eventId), data, { merge: true });
      batch.set(doc(db, "eventSecrets", eventId), { zoomLink, updatedAt: serverTimestamp() });
      await batch.commit();
      saveMsg.className = "small ok-note";
      saveMsg.textContent = data.status === "published" ? "Saved and published." : "Saved as a draft (not visible on the site).";
      if (isNew) { await loadEvents(); return showEvent(eventId); }
    } catch (e) {
      saveMsg.textContent = `Save failed: ${e.message}`;
    } finally { saveBtn.disabled = false; }
  });

  const delBtn = h("button", { class: "btn small danger", type: "button" }, "Delete event");
  delBtn.addEventListener("click", async () => {
    if (!confirm("Delete this event? Its RSVPs stay in the database but won't be shown.")) return;
    await deleteDoc(doc(db, "events", eventId));
    await deleteDoc(doc(db, "eventSecrets", eventId)).catch(() => {});
    go("events");
  });

  const editor = h("div", { class: "panel" },
    h("div", { class: "btn-row" }, back),
    h("h2", {}, isNew ? (past ? "Add past event" : "New event") : "Edit event"),
    h("div", { class: "form" },
      h("div", { class: "inline" }, lbl("Import from Meetup (optional)", meetupUrl), importBtn),
      importMsg,
      pastePanel,
      lbl("Title", f.title),
      lbl("Series", f.series, "Shown on the event. Rename the series in Settings."),
      lbl("Theme", f.theme),
      h("div", { class: "grid3" },
        lbl("Doors & appetizers (ET)", f.startsAt),
        lbl("Program / Zoom starts (ET)", f.zoomStartsAt, "Defaults to doors + 30 min"),
        lbl("Ends (ET, optional)", f.endsAt),
      ),
      lbl("Location", f.location),
      lbl("Description", f.description, "Formatting: **bold**, *italic*, - bullet, [link text](https://…). Blank line = new paragraph."),
      mdPreview(f.description),
      lbl("Zoom link (private, never shown publicly)", f.zoomLink, "Leave blank to hide the Zoom option."),
      h("h3", {}, "Cover photo and images"),
      h("p", { class: "small muted" }, "Pick a photo or flyer from your computer (JPG or PNG). The first one becomes the cover; tick Cover on another to switch. Only use images you're comfortable making public."),
      imgWrap, h("div", { class: "btn-row" }, imgPick, fileInput), uploadMsg,
      h("h3", {}, "Preview clip"),
      h("p", { class: "small muted" }, "Optional. One short video (MP4) or audio (MP3) clip, about 15 seconds. Guests see a player on the event and tap to play; it never plays by itself. Uploading a new one replaces the old one."),
      previewBox, h("div", { class: "btn-row" }, previewPick, previewFile), previewMsg,
      h("h3", {}, "Status"),
      h("label", { class: "check" }, f.published, h("span", {}, "Published (visible on the site)")),
      h("label", { class: "check" }, f.rsvpsOpen, h("span", {}, "RSVPs open")),
      h("label", { class: "check" }, f.happened, h("span", {}, "This already happened (past event, no RSVP form)")),
      h("h3", {}, "After the program"),
      h("div", { class: "grid2" }, lbl("Final attendance", f.finalAttendance, "Shown as a badge on the past event"), lbl("Up to (range)", f.finalAttendanceHigh)),
      lbl("Recap", f.recap),
      mdPreview(f.recap),
      saveMsg, saveBtn,
      isNew ? null : h("div", { class: "btn-row" }, delBtn),
    ),
  );
  if (isNew) { clear(root).append(editor); return; }
  // Existing event: RSVPs first (that's what you need on the night), details folded below.
  const formEl = editor.querySelector(".form");
  editor.querySelector("h2").remove();
  const details = h("details", { class: "panel" }, h("summary", { style: { cursor: "pointer", fontWeight: 600 } }, "Edit event details"), formEl);
  clear(root).append(
    h("div", { class: "btn-row" }, back),
    h("h2", { style: { margin: "4px 0 12px" } }, ev.title || "(untitled)"),
    rsvpPanel(eventId, ev),
    declinePanel(eventId, ev),
    textInvitePanel(eventId, ev),
    invitePanel(eventId, ev),
    details,
  );
}

function lbl(label, input, hint) {
  return h("label", { class: "field" }, h("span", { class: "label" }, label), input, hint ? h("small", { class: "muted" }, hint) : null);
}

async function shrink(file, maxEdge) {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1.5e6) return file;
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob((b) => res(b || file), "image/jpeg", 0.85));
  } catch { return file; }
}

// ---------------- RSVP panel ----------------

// Where an RSVP came from. "web" = the site's own form.
const SOURCES = [["web", "Online"], ["building-email", "Building email"], ["meetup", "Meetup"], ["building", "Building"], ["personal", "Personal"], ["walk-in", "Walk-in"]];
// Online RSVPs that came through the building manager's link (?from=building) count as "Building email".
// How many people actually came on this RSVP: the party size, unless you set a different "came" number (extra guests, or fewer).
const cameN = (r) => (!r.attended ? 0 : Number.isInteger(r.cameCount) ? r.cameCount : Number(r.partySize) || 1);
const srcOf = (d) => (d.source === "web" && d.via === "building" ? "building-email" : d.source);
const sourceLabel = (k) => (SOURCES.find(([x]) => x === k) || [k, k || "Other"])[1];

// Headcount table: sources down the side, in person / Zoom across (people, counting party size).
function headcount(rows) {
  const sum = (arr) => arr.reduce((n, r) => n + (Number(r.partySize) || 1), 0);
  const keys = [...SOURCES.map(([k]) => k), ...new Set(rows.map((r) => r.source).filter((k) => k && !SOURCES.some(([x]) => x === k)))];
  const tr = (label, rs, cls) => h("tr", { class: cls || "" }, h("th", {}, label),
    h("td", {}, String(sum(rs.filter((r) => r.mode !== "zoom")))), h("td", {}, String(sum(rs.filter((r) => r.mode === "zoom")))), h("td", {}, h("b", {}, String(sum(rs)))));
  // Walk-ins didn't RSVP: keep them out of the RSVP total and show them on their own line below it.
  const rsvps = rows.filter((r) => r.source !== "walk-in" && !r.cancelled), walkIns = rows.filter((r) => r.source === "walk-in");
  const cancelled = rows.filter((r) => r.cancelled && r.source !== "walk-in");
  const body = keys.filter((k) => k !== "walk-in").map((k) => [k, rsvps.filter((r) => r.source === k)]).filter(([, rs]) => rs.length).map(([k, rs]) => tr(sourceLabel(k), rs));
  return h("table", { class: "headcount" },
    h("thead", {}, h("tr", {}, h("th", {}, "Headcount"), h("th", {}, "In person"), h("th", {}, "Zoom"), h("th", {}, "Total"))),
    h("tbody", {}, body.length ? body : h("tr", {}, h("td", { colspan: 4, class: "muted small" }, "No RSVPs yet."))),
    h("tfoot", {}, tr("All RSVPs", rsvps, "total"), walkIns.length ? tr("Walk-ins (no RSVP)", walkIns) : null,
      cancelled.length ? tr("Cancelled (not counted)", cancelled, "muted") : null));
}

function rsvpPanel(eventId, ev) {
  const panel = h("div", { class: "panel" }, h("h2", {}, "RSVPs & attendance"));
  const counts = h("div", { class: "counts" });
  const filters = h("div", { class: "filters" });
  const search = h("input", { placeholder: "Search name", type: "search" });
  const list = h("ul", { class: "rsvp-list" });
  const bulk = h("button", { class: "btn small", type: "button" }, "Mark all shown as attended");
  let rows = [];
  let filter = "all";
  // Plus-ones linked in People, shown under the person they come with so each one's attendance is checked off.
  let people = []; const mainIdOf = new Map();
  getDocs(collection(db, "people")).then(async (ps) => {
    people = ps.docs.map((d) => ({ id: d.id, ...d.data() }));
    await mapMains(); render();
  }).catch(() => {});
  async function mapMains() {
    for (const r of rows) {
      if (mainIdOf.has(r.id)) continue;
      let id = r.personId && people.some((x) => x.id === r.personId) ? r.personId : r.email ? await emailKey(r.email) : null;
      if (!id || !people.some((x) => x.id === id)) {
        const byName = people.filter((x) => !mainOf(x, people) && normName(personName(x)) === normName(`${r.firstName || ""} ${r.lastName || ""}`));
        id = byName.length === 1 ? byName[0].id : id;
      }
      mainIdOf.set(r.id, id);
    }
  }
  const compsFor = (r) => { const m = people.find((x) => x.id === mainIdOf.get(r.id)); return m ? companionsOf(m, people) : []; };
  async function setCame(r, c, came) {
    const ids = new Set(r.companionsAttended || []);
    if (came) ids.add(c.id); else ids.delete(c.id);
    await updateDoc(doc(db, "rsvps", r.id), { companionsAttended: [...ids] });
    await setDoc(doc(db, "people", c.id), { attendedEvents: came ? arrayUnion(eventId) : arrayRemove(eventId), rsvpEvents: arrayUnion(eventId) }, { merge: true });
  }

  const started = () => { const t = toDate(ev.startsAt); return !!t && t.getTime() < Date.now(); };
  const isNoShow = (r) => !r.attended && !r.cancelled && r.source !== "walk-in";
  const FILTERS = [["all", "All"], ["unmarked", "Not marked"], ["attended", "Attended"], ["noshow", "No-show"], ["cancelled", "Cancelled"], ["in-person", "In person"],
    ["zoom", "Zoom"], ...SOURCES];
  const summary = h("div", {});
  FILTERS.forEach(([k, label]) => {
    const c = h("button", { class: "chip" + (k === filter ? " on" : ""), type: "button" }, label);
    c.addEventListener("click", () => { filter = k; filters.querySelectorAll(".chip").forEach((x) => x.classList.toggle("on", x === c)); render(); });
    filters.append(c);
  });
  search.addEventListener("input", render);

  function visible() {
    const q = search.value.trim().toLowerCase();
    return rows.filter((r) => {
      if (q && !`${r.firstName} ${r.lastName}`.toLowerCase().includes(q)) return false;
      if (filter === "unmarked") return !r.attended && !r.cancelled;
      if (filter === "attended") return r.attended;
      if (filter === "noshow") return isNoShow(r);
      if (filter === "cancelled") return !!r.cancelled;
      if (["in-person", "zoom"].includes(filter)) return r.mode === filter;
      if (SOURCES.some(([k]) => k === filter)) return r.source === filter;
      return true;
    });
  }

  function render() {
    const scrollY = window.scrollY;
    list.style.minHeight = list.offsetHeight + "px"; // hold the page height while the list is rebuilt
    try { renderInner(); } finally {
      list.style.minHeight = "";
      if (Math.abs(window.scrollY - scrollY) > 1) window.scrollTo(0, scrollY);
    }
  }
  function renderInner() {
    const sum = (arr) => arr.reduce((n, r) => n + (Number(r.partySize) || 1), 0);
    const live = rows.filter((r) => !r.cancelled);
    const ip = live.filter((r) => r.mode !== "zoom");
    const zm = live.filter((r) => r.mode === "zoom");
    const nCancel = sum(rows.filter((r) => r.cancelled));
    const nNoShow = sum(ip.filter(isNoShow));
    const ipRsvp = sum(ip.filter((r) => r.source !== "walk-in"));
    const ipAtt = ip.reduce((n, r) => n + cameN(r), 0);
    const zmRsvp = sum(zm); const zmAtt = zm.reduce((n, r) => n + cameN(r), 0);
    const fill = ipRsvp ? Math.round((ipAtt / ipRsvp) * 100) + "%" : "—";
    clear(counts).append(
      cnt(`${ipRsvp} / ${ipAtt}`, "In person RSVP / came"),
      cnt(`${zmRsvp} / ${zmAtt}`, "Zoom RSVP / joined"),
      cnt(ev.finalAttendance != null ? (ev.finalAttendanceHigh ? `${ev.finalAttendance}–${ev.finalAttendanceHigh}` : ev.finalAttendance) : ipAtt, ev.finalAttendance != null ? "Official room count" : "In the room (marked)"),
      cnt(fill, "Came ÷ RSVP'd (in person)"),
      cnt(`${nCancel} / ${started() ? nNoShow : "—"}`, "Cancelled / no-show"),
    );
    clear(summary).append(headcount(rows));
    clear(list);
    const vis = visible().sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
    if (!vis.length) list.append(h("li", { class: "muted small" }, rows.length ? "No matches." : "No RSVPs yet."));
    vis.forEach((r) => {
      const tog = h("button", { class: "toggle" + (r.attended ? " on" : r.cancelled ? " cancelled" : ""), type: "button" }, r.attended ? "✓ Came" : r.cancelled ? "Cancelled" : "Came?");
      const comps = compsFor(r);
      // Marked Came: how many actually came. The RSVP's party size stays as booked.
      let cameSel = null;
      if (r.attended && r.source !== "walk-in") {
        const booked = Number(r.partySize) || 1, n = cameN(r);
        cameSel = h("select", { class: "party-select came-select" + (n !== booked ? " differs" : ""), title: `RSVP'd ${booked}. How many actually came?` },
          Array.from({ length: Math.max(12, n, booked) }, (_, i) => h("option", { value: i + 1, selected: i + 1 === n },
            `${i + 1} came${i + 1 > booked ? ` (+${i + 1 - booked})` : i + 1 < booked ? ` (${i + 1 - booked})` : ""}`)));
        cameSel.addEventListener("change", async () => {
          const v = parseInt(cameSel.value, 10);
          cameSel.disabled = true;
          try { await updateDoc(doc(db, "rsvps", r.id), { cameCount: v === booked ? null : v }); }
          catch (e) { alertLike(e.message); cameSel.value = String(n); cameSel.disabled = false; }
        });
      }
      tog.addEventListener("click", async () => {
        await updateDoc(doc(db, "rsvps", r.id), { attended: !r.attended, cancelled: false });
        // No email on the RSVP, so the server can't match it to People: record attendance on the person here.
        const pid = mainIdOf.get(r.id);
        if (!r.email && pid) await setDoc(doc(db, "people", pid), { attendedEvents: !r.attended ? arrayUnion(eventId) : arrayRemove(eventId), rsvpEvents: arrayUnion(eventId) }, { merge: true });
        // Main person came: check off their plus-ones too (untick any who didn't). Didn't come: clear them.
        if (!r.attended) for (const c of comps.slice(0, Math.max(0, (Number(r.partySize) || 1) - 1))) await setCame(r, c, true);
        else for (const c of comps) if ((r.companionsAttended || []).includes(c.id)) await setCame(r, c, false);
      });
      const plus = comps.length ? h("div", { class: "plus-ones" }, comps.map((c) => {
        const on = (r.companionsAttended || []).includes(c.id);
        const b = h("button", { class: "toggle small" + (on ? " on" : ""), type: "button", title: "Plus-one: did they come?" }, `${on ? "✓ " : ""}${personName(c)}${on ? "" : "?"}`);
        b.addEventListener("click", () => setCame(r, c, !on));
        return b;
      })) : null;
      const actions = h("div", { class: "row-actions" });
      if (r.email) {
        const resend = h("button", { class: "btn small", type: "button", title: "Resend confirmation email" }, "✉");
        resend.addEventListener("click", async () => {
          resend.disabled = true;
          try { await httpsCallable(functions, "resendConfirmation")({ rsvpId: r.id }); resend.textContent = "Sent"; } catch (e) { alertLike(e.message); resend.disabled = false; }
        });
        actions.append(resend);
      }
      // Party size: fix it right here (e.g. a plus-one who isn't coming this time).
      const ps = Number(r.partySize) || 1;
      const size = h("select", { class: "party-select", title: "Party size" },
        Array.from({ length: Math.max(10, ps) }, (_, i) => h("option", { value: i + 1, selected: i + 1 === ps }, i ? `Party of ${i + 1}` : "Just 1")));
      size.addEventListener("change", async () => {
        size.disabled = true;
        try { await updateDoc(doc(db, "rsvps", r.id), { partySize: parseInt(size.value, 10) }); }
        catch (e) { alertLike(e.message); size.value = String(ps); }
        size.disabled = false;
      });
      actions.prepend(size);
      // Let you know ahead they can't come (weather, sick): a legitimate cancel, not a no-show.
      if (r.source !== "walk-in") {
        const cx = h("button", { class: "btn small" + (r.cancelled ? " on" : ""), type: "button", title: r.cancelled ? "Undo: they're back on the list" : "They let you know they can't come (not a no-show)" }, r.cancelled ? "Undo cancel" : "Cancelled");
        cx.addEventListener("click", async () => {
          cx.disabled = true;
          try {
            const on = !r.cancelled;
            await updateDoc(doc(db, "rsvps", r.id), { cancelled: on, cancelledAt: on ? serverTimestamp() : null, ...(on ? { attended: false } : {}) });
            const pid = mainIdOf.get(r.id);
            if (on && !r.email && pid && r.attended) await setDoc(doc(db, "people", pid), { attendedEvents: arrayRemove(eventId) }, { merge: true });
            if (on) for (const c of comps) if ((r.companionsAttended || []).includes(c.id)) await setCame(r, c, false);
          } catch (e) { alertLike(e.message); cx.disabled = false; }
        });
        actions.prepend(cx);
      }
      const del = h("button", { class: "btn small danger", type: "button", title: "Delete" }, "×");
      del.addEventListener("click", () => { if (confirm(`Remove ${r.firstName} ${r.lastName}?`)) deleteDoc(doc(db, "rsvps", r.id)); });
      actions.append(del);
      const meta = [r.cancelled ? "Cancelled ahead" : started() && isNoShow(r) ? "No-show" : null, r.mode === "zoom" ? "Zoom" : "In person", sourceLabel(r.source), r.email, fmtPhone(r.phone), r.note].filter(Boolean).join(" · ");
      list.append(h("li", { class: "rsvp-row" + (r.cancelled ? " is-cancelled" : "") },
        tog, cameSel,
        h("div", { class: "who" }, h("div", { class: "name" }, `${r.firstName} ${r.lastName}`, r.partySize > 1 ? ` (+${r.partySize - 1})` : ""), h("div", { class: "meta" }, meta), plus),
        actions));
    });
  }

  bulk.addEventListener("click", async () => {
    const vis = visible().filter((r) => !r.attended && !r.cancelled);
    if (!vis.length || !confirm(`Mark ${vis.length} as attended?`)) return;
    const b = writeBatch(db);
    vis.forEach((r) => {
      b.update(doc(db, "rsvps", r.id), { attended: true });
      const pid = mainIdOf.get(r.id);
      if (!r.email && pid) b.set(doc(db, "people", pid), { attendedEvents: arrayUnion(eventId), rsvpEvents: arrayUnion(eventId) }, { merge: true });
    });
    await b.commit();
  });

  // Quick add: Meetup, building, personal (text/phone) RSVPs and walk-ins
  const a = {
    firstName: h("input", { placeholder: "First name", autocomplete: "off" }),
    lastName: h("input", { placeholder: "Last name (optional)", autocomplete: "off" }),
    partySize: h("select", {}, Array.from({ length: 10 }, (_, i) => h("option", { value: i + 1 }, i ? `Party of ${i + 1}` : "Just 1"))),
    source: h("select", {}, SOURCES.filter(([k]) => k !== "web" && k !== "building-email").map(([k, l]) => h("option", { value: k }, l))),
    mode: h("select", {}, h("option", { value: "in-person" }, "In person"), ev.zoomEnabled ? h("option", { value: "zoom" }, "Zoom") : null),
    email: h("input", { type: "email", placeholder: "Email (optional)", autocomplete: "off" }),
    phone: h("input", { type: "tel", placeholder: "Phone (optional)", autocomplete: "off" }),
    note: h("input", { placeholder: "Note (optional)", autocomplete: "off" }),
    toPeople: h("input", { type: "checkbox", checked: true }),
  };
  // Pick someone already in People: fills in their details, and party size = them + their plus-ones.
  let picked = null;
  const pickList = h("datalist", { id: "qa-people" });
  const pickLabel = (p) => [personName(p) || p.email || p.phone, p.group].filter(Boolean).join(" · ");
  const pick = h("input", { type: "search", placeholder: "Find in People (type a name)", list: "qa-people", autocomplete: "off" });
  const fillPick = () => {
    clear(pickList);
    people.filter((p) => !mainOf(p, people)).sort((x, y) => pickLabel(x).localeCompare(pickLabel(y)))
      .forEach((p) => pickList.append(h("option", { value: pickLabel(p) })));
  };
  pick.addEventListener("focus", fillPick);
  pick.addEventListener("input", () => {
    const p = people.find((x) => !mainOf(x, people) && pickLabel(x) === pick.value);
    if (!p) return;
    picked = p;
    a.firstName.value = p.firstName || ""; a.lastName.value = p.lastName || "";
    a.email.value = p.email || ""; a.phone.value = fmtPhone(p.phone) || "";
    a.partySize.value = String(Math.min(10, 1 + companionsOf(p, people).length));
    if (p.remoteOnly && [...a.mode.options].some((o) => o.value === "zoom")) a.mode.value = "zoom";
    addMsg.className = "small muted"; addMsg.textContent = `${personName(p)} filled in. Check the source and party size, then Add RSVP.`;
  });
  const addMsg = h("span", { class: "small ok-note" });
  const addBtn = h("button", { class: "btn primary", type: "submit" }, "Add RSVP");
  const addForm = h("form", { class: "add-person" },
    h("h3", {}, "Quick add"),
    h("p", { class: "small muted" }, "For Meetup RSVPs, building RSVPs from the concierge, people who told you in person or by text, and walk-ins. Already in People? Find them first. Someone new is added to People too (untick below to skip). Walk-ins are marked Came and don't count as RSVPs."),
    h("div", { class: "field" }, pick, pickList),
    h("div", { class: "grid3" }, a.source, a.mode, a.partySize),
    h("div", { class: "grid2" }, a.firstName, a.lastName),
    h("div", { class: "grid3" }, a.email, a.phone, a.note),
    h("label", { class: "check small" }, a.toPeople, " Add to People if they're new"),
    h("div", { class: "btn-row" }, addBtn, addMsg));
  addForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!a.firstName.value.trim()) return a.firstName.focus();
    const email = a.email.value.trim().toLowerCase();
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { addMsg.className = "small error"; addMsg.textContent = "That email doesn't look right."; return; }
    addBtn.disabled = true;
    // Still the picked person? (You may have typed over the name.)
    let who = picked && a.firstName.value.trim() === (picked.firstName || "") && a.lastName.value.trim() === (picked.lastName || "") ? picked : null;
    const walkIn = a.source.value === "walk-in";
    let newPerson = false;
    try {
      // Not picked from People and no email (an email links them up on its own): match by name, or add them as a new person.
      if (!who && !email) {
        const same = people.filter((x) => !mainOf(x, people) && normName(personName(x)) === normName(`${a.firstName.value.trim()} ${a.lastName.value.trim()}`));
        if (same.length === 1) who = same[0];
        else if (!same.length && a.toPeople.checked) {
          const id = "p_" + [...crypto.getRandomValues(new Uint8Array(10))].map((x) => x.toString(16).padStart(2, "0")).join("");
          const p = { firstName: a.firstName.value.trim(), lastName: a.lastName.value.trim(), email: null, phone: fmtPhone(a.phone.value.trim()) || null,
            notes: a.note.value.trim(), group: null, optIn: false, remoteOnly: false, rsvpEvents: [], attendedEvents: [],
            addedBy: walkIn ? "walk-in" : "quick-add", createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
          await setDoc(doc(db, "people", id), p);
          who = { id, ...p }; people.push(who); newPerson = true;
        }
      }
      const ref = await addDoc(collection(db, "rsvps"), {
        ...(who ? { personId: who.id } : {}),
        eventId, firstName: a.firstName.value.trim(), lastName: a.lastName.value.trim(),
        partySize: parseInt(a.partySize.value, 10) || 1,
        mode: a.mode.value, source: a.source.value, email: email || null, phone: fmtPhone(a.phone.value.trim()) || null,
        note: a.note.value.trim() || null, optIn: false,
        attended: walkIn, createdAt: serverTimestamp(), createdBy: user.uid,
      });
      if (who) {
        // RSVPs without an email don't reach People on their own, so record it on the person here.
        await setDoc(doc(db, "people", who.id), { ...(walkIn ? { attendedEvents: arrayUnion(eventId) } : { rsvpEvents: arrayUnion(eventId) }), updatedAt: serverTimestamp() }, { merge: true });
        mainIdOf.set(ref.id, who.id);
      }
      addMsg.className = "small ok-note";
      addMsg.textContent = `Added ${a.firstName.value.trim()} (${sourceLabel(a.source.value)}${walkIn ? ", marked Came" : ""}).${newPerson ? " New in People." : who && !picked ? " Matched in People." : ""}`;
      for (const k of ["firstName", "lastName", "email", "phone", "note"]) a[k].value = "";
      a.partySize.value = "1"; pick.value = ""; picked = null;
      a.firstName.focus();
    } catch (err) { addMsg.className = "small error"; addMsg.textContent = err.message; }
    addBtn.disabled = false;
  });

  // Door list: every RSVP for this event, sorted by last name, as a CSV for printing.
  const dlRsvps = h("button", { class: "btn small", type: "button" }, "Download RSVPs (CSV)");
  dlRsvps.addEventListener("click", () => {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const sorted = [...rows].sort((x, y) => `${x.lastName || ""} ${x.firstName || ""}`.localeCompare(`${y.lastName || ""} ${y.firstName || ""}`, undefined, { sensitivity: "base" }));
    const lines = sorted.map((r) => {
      const ps = Number(r.partySize) || 1;
      const names = compsFor(r).slice(0, ps - 1).map(personName);
      const extra = ps - 1 - names.length;
      const plus = [...names, ...(extra > 0 ? [`+${extra} guest${extra > 1 ? "s" : ""}`] : [])].join("; ");
      return [r.lastName, r.firstName, ps, r.mode === "zoom" ? "Zoom" : "In person", sourceLabel(r.source), r.email, fmtPhone(r.phone), r.note, r.attended ? "yes" : r.cancelled ? "cancelled" : "", r.attended ? cameN(r) : "", plus].map(q).join(",");
    });
    const csv = "\ufeff" + ["Last,First,Party size,Mode,Source,Email,Phone,Note,Attended,Came,Plus-ones", ...lines].join("\r\n");
    const when = toDate(ev.startsAt);
    const day = when ? when.toLocaleDateString("en-CA", { timeZone: "America/New_York" }) : "";
    const name = `rsvps ${day} ${ev.title || ""}`.trim().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-").toLowerCase();
    const a = h("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: `${name || "rsvps"}.csv` });
    document.body.append(a); a.click(); a.remove();
  });

  // Printable door list for this one show: big type, a box to tick, RSVP'd party size, a blank for how many came, walk-in lines.
  const printList = h("button", { class: "btn small primary", type: "button" }, "Print door list");
  printList.addEventListener("click", () => {
    const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const inPerson = rows.filter((r) => r.mode !== "zoom" && r.source !== "walk-in" && !r.cancelled)
      .sort((x, y) => `${x.lastName || ""} ${x.firstName || ""}`.localeCompare(`${y.lastName || ""} ${y.firstName || ""}`, undefined, { sensitivity: "base" }));
    const total = inPerson.reduce((n, r) => n + (Number(r.partySize) || 1), 0);
    const when = toDate(ev.startsAt);
    const whenTxt = when ? when.toLocaleString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
    const line = (r) => {
      const ps = Number(r.partySize) || 1;
      const names = compsFor(r).slice(0, ps - 1).map(personName);
      const extra = ps - 1 - names.length;
      const plus = [...names, ...(extra > 0 ? [`+${extra} guest${extra > 1 ? "s" : ""}`] : [])].join(", ");
      const info = [plus && `with ${plus}`, r.note].filter(Boolean).map(esc).join("<br>");
      return `<tr><td class="box"></td><td class="name">${esc([r.lastName, r.firstName].filter(Boolean).join(", "))}</td><td class="num">${ps}</td><td class="came"></td><td class="info">${info}</td></tr>`;
    };
    const blank = `<tr class="blank"><td class="box"></td><td></td><td class="num"></td><td class="came"></td><td></td></tr>`;
    const head = (last) => `<thead><tr><th></th><th>Name</th><th>RSVP'd</th><th>Came</th><th>${last}</th></tr></thead>`;
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Door list - ${esc(ev.title || "")}</title><style>
      body { font-family: Arial, Helvetica, sans-serif; margin: 0.4in; color: #000; }
      h1 { font-size: 24pt; margin: 0 0 4px; } .sub { font-size: 14pt; margin: 0 0 14px; }
      table { width: 100%; border-collapse: collapse; font-size: 16pt; border: 2px solid #000; }
      th { text-align: left; font-size: 12pt; border: 1px solid #000; border-bottom: 2px solid #000; padding: 4px 6px; background: #eee; }
      td { border: 1px solid #666; padding: 9px 6px; vertical-align: top; }
      tr { page-break-inside: avoid; } thead { display: table-header-group; }
      td.box { width: 26px; border: 2px solid #000; }
      .num { width: 70px; text-align: center; } .came { width: 80px; }
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .name { font-weight: bold; } .info { font-size: 12pt; }
      tr.blank td { height: 34px; } h2 { font-size: 16pt; margin: 22px 0 6px; }
      .tip { font-size: 11pt; color: #444; margin-top: 10px; }
      .bar { margin-bottom: 14px; } .bar button { font-size: 16px; padding: 8px 16px; }
      @media print { .bar { display: none; } }
    </style></head><body>
      <div class="bar"><button onclick="print()">Print</button></div>
      <h1>${esc(ev.title || "Door list")}</h1>
      <p class="sub">${esc(whenTxt)} &middot; ${inPerson.length} RSVPs, ${total} people expected</p>
      <table>${head("Plus-ones / notes")}<tbody>${inPerson.map(line).join("") || `<tr><td colspan="5">No in-person RSVPs yet.</td></tr>`}</tbody></table>
      <h2>Walk-ins</h2>
      <table>${head("Notes")}<tbody>${Array(12).fill(blank).join("")}</tbody></table>
      <p class="tip">Tick the box when someone arrives. If a different number came than RSVP'd, write it under "Came".</p>
    </body></html>`;
    const w = window.open("", "_blank");
    if (!w) return alertLike("Your browser blocked the print window. Allow pop-ups for this site and try again.");
    w.document.write(html); w.document.close(); w.focus();
    setTimeout(() => w.print(), 300);
  });

  panel.append(counts, summary, h("div", { class: "inline" }, h("div", { class: "field" }, search), bulk, printList, dlRsvps), filters, list, addForm);
  unsubRsvps = onSnapshot(query(collection(db, "rsvps"), where("eventId", "==", eventId)), (snap) => {
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data(), source: srcOf(d.data()) }));
    render();
    if (people.length) mapMains().then(render);
  });
  return panel;
}

// ---- v1.38: "Can't make it" replies for this program: tally by reason, with the Other text.
const DECLINE_LABELS = { busy: "Would love to come but busy", "not-interested": "Not interested in this program", other: "Other" };
let unsubDeclines = null;
function declinePanel(eventId, ev) {
  const panel = h("details", { class: "panel" });
  const sum = h("summary", { style: { cursor: "pointer", fontWeight: 600 } }, "Can't make it");
  const tally = h("div", { class: "counts" });
  const list = h("ul", { class: "rsvp-list" });
  panel.append(sum, h("p", { class: "small muted" }, "People who tapped \"Can't make it\" on the site or in an invite email. They don't count in the headcount, get no reminders, and aren't emailed invites for this program again. If they RSVP later, their reply here is removed."), tally, list);
  let rows = [], rsvpKeys = new Set();
  const draw = () => {
    sum.textContent = `Can't make it (${rows.length})`;
    clear(tally).append(...Object.entries(DECLINE_LABELS).map(([k, l]) => cnt(rows.filter((r) => r.reason === k).length, l)));
    clear(list);
    if (!rows.length) list.append(h("li", { class: "muted small" }, "No one yet."));
    rows.sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`)).forEach((r) => {
      const when = toDate(r.createdAt);
      const also = rsvpKeys.has(r.personId) || (r.email && rsvpKeys.has(r.email));
      const del = h("button", { class: "btn small danger", type: "button", title: "Delete this reply" }, "×");
      del.addEventListener("click", () => { if (confirm(`Delete ${r.firstName}'s "Can't make it"?`)) deleteDoc(doc(db, "declines", r.id)).catch((e) => alertLike(e.message)); });
      list.append(h("li", { class: "rsvp-row" },
        h("div", { class: "who" }, h("div", { class: "name" }, `${r.firstName || ""} ${r.lastName || ""}`.trim()),
          h("div", { class: "meta" }, [DECLINE_LABELS[r.reason] || r.reason, r.email, when ? when.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : null, also ? "⚠ also has an RSVP" : null].filter(Boolean).join(" · ")),
          r.reason === "other" && r.otherText ? h("div", { class: "meta" }, `“${r.otherText}”`) : null),
        h("div", { class: "row-actions" }, del)));
    });
  };
  if (unsubDeclines) unsubDeclines();
  unsubDeclines = onSnapshot(query(collection(db, "declines"), where("eventId", "==", eventId)), (snap) => {
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    draw();
  }, () => {});
  getDocs(query(collection(db, "rsvps"), where("eventId", "==", eventId))).then((rs) => {
    rs.docs.forEach((d) => { const x = d.data(); if (x.cancelled) return; if (x.personId) rsvpKeys.add(x.personId); if (x.email) rsvpKeys.add(x.email.toLowerCase()); });
    draw();
  }).catch(() => {});
  draw();
  return panel;
}

let unsubText = null;
// ---- Invite by text, from inside the event: who you've texted, who has RSVP'd, in batches.
function textInvitePanel(eventId, ev) {
  const panel = h("details", { class: "panel", open: true }, h("summary", { style: { cursor: "pointer", fontWeight: 600 } }, "Invite by text"));
  const when = toDate(ev.startsAt);
  const whenTxt = when ? when.toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" }) : "";
  const live = ev.status === "published" && ev.rsvpsOpen && !ev.happened;
  panel.append(h("p", { class: "small muted" }, live
    ? `Open this on your phone and tap Text: Messages opens with an invite to ${ev.title}${whenTxt ? ` on ${whenTxt}` : ""} and their personal link, which opens this program's RSVP form with their details filled in. Each tap is remembered, so you can go in batches.`
    : "Publish the event and open RSVPs before texting invites."));
  if (!live) return panel;
  let people = []; let rsvps = []; let filter = "todo";
  const list = h("ul", { class: "rsvp-list" });
  const counts = h("p", { class: "small" });
  const search = h("input", { type: "search", placeholder: "Search name or unit" });
  const filters = h("div", { class: "filters" });
  [["todo", "Not texted yet"], ["texted", "Texted, no RSVP yet"], ["opened", "Opened link, no RSVP"], ["going", "RSVP'd"], ["declined", "Can't make it"], ["all", "Everyone"]].forEach(([k, label]) => {
    const c = h("button", { class: "chip" + (k === filter ? " on" : ""), type: "button" }, label);
    c.addEventListener("click", () => { filter = k; filters.querySelectorAll(".chip").forEach((x) => x.classList.toggle("on", x === c)); render(); });
    filters.append(c);
  });
  search.addEventListener("input", () => render());
  let going = new Set();
  async function computeGoing() {
    const ids = new Set();
    for (const r of rsvps) {
      if (r.personId) { ids.add(r.personId); continue; }
      if (r.email) { const k = await emailKey(r.email); if (people.some((p) => p.id === k)) { ids.add(k); continue; } }
      const m = people.filter((p) => normName(personName(p)) === normName(`${r.firstName || ""} ${r.lastName || ""}`));
      if (m.length === 1) ids.add(m[0].id);
    }
    going = ids;
  }
  const textedAt = (p) => toDate(p.texted && p.texted[eventId]);
  // v1.38: opened their personal link for this program; said "Can't make it".
  const openedAt = (p) => toDate(p.opened && p.opened[eventId]);
  let declined = new Map();
  getDocs(query(collection(db, "declines"), where("eventId", "==", eventId))).then((ds) => {
    ds.docs.forEach((d) => { const x = d.data(); declined.set(x.personId, x); if (x.email) declined.set(x.email, x); });
    if (people.length) render();
  }).catch(() => {});
  const declineOf = (p) => declined.get(p.id) || (p.email && declined.get(p.email)) || null;
  async function link(p) {
    if (!p.token) {
      const t = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, "0")).join("");
      await setDoc(doc(db, "people", p.id), { token: t }, { merge: true }); p.token = t;
    }
    let base = settings.siteUrl || DEFAULTS.siteUrl;
    if (USE_EMULATOR) base = new URL("../", location.href).href;
    return `${base}?g=${p.token}&e=${encodeURIComponent(eventId)}`;
  }
  async function markTexted(p) {
    await setDoc(doc(db, "people", p.id), { texted: { [eventId]: serverTimestamp() } }, { merge: true });
    p.texted = { ...(p.texted || {}), [eventId]: new Date() };
  }
  function render() {
    const q = search.value.trim().toLowerCase();
    const pool = people.filter((p) => !mainOf(p, people) && !(p.remoteOnly && !ev.zoomEnabled));
    const waiting = (p) => !going.has(p.id) && !declineOf(p);
    const nGoing = pool.filter((p) => going.has(p.id)).length;
    const nDecl = pool.filter((p) => !going.has(p.id) && declineOf(p)).length;
    const nTexted = pool.filter((p) => waiting(p) && textedAt(p)).length;
    const nOpened = pool.filter((p) => waiting(p) && openedAt(p)).length;
    counts.textContent = `${pool.length} people · ${nTexted} texted, waiting · ${nOpened} opened their link, no RSVP · ${nGoing} RSVP'd · ${nDecl} can't make it · ${pool.filter((p) => waiting(p) && !textedAt(p)).length} not texted yet`;
    const vis = pool.filter((p) => {
      if (q && !`${personName(p)} ${p.group || ""}`.toLowerCase().includes(q)) return false;
      if (filter === "todo") return waiting(p) && !textedAt(p);
      if (filter === "texted") return waiting(p) && !!textedAt(p);
      if (filter === "opened") return waiting(p) && !!openedAt(p);
      if (filter === "going") return going.has(p.id);
      if (filter === "declined") return !going.has(p.id) && !!declineOf(p);
      return true;
    });
    clear(list);
    if (!vis.length) list.append(h("li", { class: "muted small" }, "No one here."));
    vis.forEach((p) => {
      const t = textedAt(p);
      const md = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const o = openedAt(p), dc = declineOf(p);
      const status = going.has(p.id) ? "✓ RSVP'd" : [dc ? `can't make it (${DECLINE_LABELS[dc.reason] || dc.reason})` : null, t ? `texted ${md(t)}` : null, o ? `opened link ${md(o)}` : null].filter(Boolean).join(" · ") || (p.phone ? "" : "no phone: use Copy link");
      const comps = companionsOf(p, people);
      const actions = h("div", { class: "row-actions" });
      if (p.phone) {
        const b = h("button", { class: "btn small" + (t ? "" : " primary"), type: "button" }, t ? "Text again" : "Text");
        b.addEventListener("click", async () => {
          try {
            const l = await link(p);
            const body = `Hi ${p.firstName || ""}! You're invited to ${ev.title}${whenTxt ? ` on ${whenTxt}` : ""}. RSVP here (your details are filled in): ${l}`;
            const num = String(p.phone).replace(/[^\d+]/g, "");
            const sep = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) ? "&" : "?";
            await markTexted(p);
            location.href = `sms:${num}${sep}body=${encodeURIComponent(body)}`;
            render();
          } catch (e) { alertLike(e.message); }
        });
        actions.append(b);
      }
      const copy = h("button", { class: "btn small", type: "button" }, "Copy link");
      copy.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(await link(p)); await markTexted(p); copy.textContent = "Copied!"; setTimeout(render, 1200); }
        catch (e) { copy.textContent = "Copy failed"; }
      });
      actions.append(copy);
      list.append(h("li", { class: "rsvp-row" },
        h("div", { class: "who" }, h("div", { class: "name" }, personName(p) || p.email || p.phone),
          h("div", { class: "meta" }, [p.group, comps.length ? `+ ${comps.map(personName).join(", ")}` : null, status].filter(Boolean).join(" · "))),
        actions));
    });
  }
  panel.append(counts, h("div", { class: "field" }, search), filters, list);
  getDocs(collection(db, "people")).then(async (ps) => {
    people = ps.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((x, y) => `${x.lastName || ""} ${x.firstName || ""}`.localeCompare(`${y.lastName || ""} ${y.firstName || ""}`));
    await computeGoing(); render();
  });
  if (unsubText) unsubText();
  unsubText = onSnapshot(query(collection(db, "rsvps"), where("eventId", "==", eventId)), async (snap) => {
    rsvps = snap.docs.map((d) => d.data());
    if (people.length) { await computeGoing(); render(); }
  });
  return panel;
}

function invitePanel(eventId, ev) {
  const call = (mode) => httpsCallable(functions, "sendInvites")({ eventId, mode });
  const status = h("p", { class: "small muted" }, "Checking who to invite…");
  const test = h("button", { class: "btn", type: "button" }, "Send a test to me");
  const sendBtn = h("button", { class: "btn primary", type: "button", disabled: true }, "Send invites");
  const msg = h("p", { class: "small" });
  let count = 0;
  async function preview() {
    if (ev.status !== "published" || !ev.rsvpsOpen || ev.happened) {
      status.textContent = "Publish the event and open RSVPs to send invites."; return;
    }
    try {
      const r = (await call("preview")).data;
      count = r.count;
      status.textContent = `${r.count} ${r.count === 1 ? "person" : "people"} to invite (OK to email, not yet RSVP'd, not yet invited).`
        + (r.alreadyRsvpd ? ` ${r.alreadyRsvpd} already RSVP'd.` : "") + (r.alreadyTexted ? ` ${r.alreadyTexted} already texted.` : "") + (r.alreadyInvited ? ` ${r.alreadyInvited} already invited.` : "") + (r.remoteSkipped ? ` ${r.remoteSkipped} Zoom-only people skipped (no Zoom this time).` : "") + (r.declined ? ` ${r.declined} can't make it.` : "");
      sendBtn.disabled = !count;
      sendBtn.textContent = count ? `Send invites to ${count}` : "Send invites";
    } catch (e) { status.textContent = e.message; }
  }
  test.addEventListener("click", async () => {
    test.disabled = true; msg.className = "small"; msg.textContent = "Sending…";
    try { const r = (await call("test")).data; msg.className = "small ok-note"; msg.textContent = `Test sent to ${r.to}.`; }
    catch (e) { msg.className = "small error"; msg.textContent = e.message; }
    test.disabled = false;
  });
  sendBtn.addEventListener("click", async () => {
    if (!confirm(`Email an invitation to ${count} ${count === 1 ? "person" : "people"}?`)) return;
    sendBtn.disabled = true; msg.className = "small"; msg.textContent = "Sending… this can take a minute.";
    try {
      const r = (await call("send")).data;
      msg.className = r.failed.length ? "small error" : "small ok-note";
      msg.textContent = `Sent ${r.sent}.` + (r.failed.length ? ` Failed: ${r.failed.join(", ")}.` : "") + (r.remaining ? ` ${r.remaining} left (Gmail daily limit), send again tomorrow.` : "");
    } catch (e) { msg.className = "small error"; msg.textContent = e.message; }
    preview();
  });
  preview();
  return h("div", { class: "panel" }, h("h2", {}, "Invite people"),
    h("p", { class: "small muted" }, `Emails everyone on the People list who's OK to email, with a personal "RSVP${ev.zoomEnabled ? " in person\" and \"RSVP on Zoom" : ""}" button${ev.zoomEnabled ? "s" : ""}.${ev.zoomEnabled ? "" : " No Zoom this time, so Zoom-only people are skipped."} Their details are filled in, so they just tap "Yes, I'm coming!". Skips anyone already texted or already RSVP'd for this program, and each person is only emailed once.`),
    status, h("div", { class: "btn-row" }, test, sendBtn), msg);
}

function cnt(big, small) { return h("div", { class: "count" }, h("b", {}, String(big)), h("span", {}, small)); }
function alertLike(msg) { root.prepend(h("p", { class: "error panel" }, msg)); }

// ---------------- People ----------------
// One record per email (doc id = hash of the email, same as the server uses).

async function emailKey(email) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.trim().toLowerCase()));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 40);
}

// Plus-ones: a People record with withId (the main person's id) and withName (their name, a fallback
// if the main record later moves to an email key). They come along on the main person's RSVP.
const normName = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const personName = (p) => `${p.firstName || ""} ${p.lastName || ""}`.trim();
// Nicknames: "Bill" and "William" are the same first name.
const NICK = [["william","bill","billy","will","willy","liam"],["robert","bob","bobby","rob","robbie","bert"],["richard","rick","ricky","dick","rich","richie"],["james","jim","jimmy","jamie"],["john","johnny","jack","jon"],["joseph","joe","joey"],["michael","mike","mikey","mick"],["thomas","tom","tommy"],["charles","charlie","chuck","chas"],["edward","ed","eddie","ted","ned"],["anthony","tony"],["daniel","dan","danny"],["david","dave","davey"],["steven","stephen","steve"],["christopher","chris","kit"],["matthew","matt"],["nicholas","nick","nicky"],["andrew","andy","drew"],["kenneth","ken","kenny"],["ronald","ron","ronnie"],["donald","don","donnie"],["gerald","gerry","jerry"],["lawrence","larry"],["leonard","len","lenny","leo"],["peter","pete"],["philip","phillip","phil"],["samuel","sam","sammy"],["timothy","tim","timmy"],["benjamin","ben","benny"],["alexander","alex","al","sandy"],["albert","al","bert"],["frederick","fred","freddy"],["francis","frank","fran"],["patrick","pat"],["gregory","greg"],["jeffrey","geoffrey","jeff"],["raymond","ray"],["eugene","gene"],["vincent","vince","vinny"],["victor","vic"],["walter","walt","wally"],["harold","harry","hal"],["henry","hank","harry"],["elizabeth","liz","lizzie","beth","betty","betsy","eliza","libby"],["margaret","maggie","meg","peggy","marge","margie","peg"],["katherine","catherine","kathryn","kate","katie","kathy","cathy","kat"],["patricia","pat","patty","trish","tricia"],["jennifer","jen","jenny"],["susan","sue","susie","suzanne"],["deborah","debra","deb","debbie"],["barbara","barb","barbie"],["dorothy","dot","dottie"],["rebecca","becky","becca"],["christine","christina","chris","tina","chrissy"],["victoria","vicky","tori"],["theresa","teresa","terry","tess"],["judith","judy"],["carolyn","carol","carole","caroline"],["joanne","joan","jo","joann"],["nancy","nan"],["eleanor","ellie","nora","elly"],["helen","nell"],["virginia","ginny","ginger"],["josephine","jo","josie"],["abigail","abby"],["samantha","sam"],["alexandra","alex","sandra","sandy","lexi"],["cynthia","cindy"],["pamela","pam"],["sandra","sandy"],["dianne","diane","diana","di"],["jeanette","jeannette","jean"],["ann","anne","anna","annie"],["mary","marie","molly"],["lucille","lucy"],["frances","fran","frannie"]];
const nickOf = new Map();
NICK.forEach((g) => g.forEach((x) => nickOf.set(x, new Set([...(nickOf.get(x) || []), ...g]))));
const sameFirstName = (a, b) => a === b || (nickOf.get(a) || new Set()).has(b);
function mainOf(c, people) {
  if (!c.withId && !c.withName) return null;
  return people.find((x) => x.id === c.withId) || people.find((x) => c.withName && normName(personName(x)) === normName(c.withName)) || null;
}
function companionsOf(m, people) {
  const n = normName(personName(m));
  return people.filter((c) => c.id !== m.id && (c.withId === m.id || (c.withName && !people.some((x) => x.id === c.withId) && normName(c.withName) === n)));
}

async function showPeople() {
  clear(root).append(h("p", { class: "muted" }, "Loading…"));
  const [ps, us, evs, ds] = await Promise.all([getDocs(collection(db, "people")), getDocs(collection(db, "unsubscribes")), loadEvents(),
    getDocs(collection(db, "declines")).catch(() => ({ docs: [] }))]);
  const unsub = new Set(us.docs.map((d) => d.data().email));
  // v1.38: "Can't make it" replies, matched to a person by id or email.
  const declines = ds.docs.map((d) => d.data());
  const declinesOf = (p) => declines.filter((x) => x.personId === p.id || (p.email && x.email === p.email));
  const upcomingIds = new Set(evs.filter((e) => e.status === "published" && !e.happened && e.startsAt && e.startsAt > new Date()).map((e) => e.id));
  // Opened their personal link for an upcoming program but haven't RSVP'd or said "Can't make it".
  const openedNoReply = (p) => Object.keys(p.opened || {}).filter((id) => upcomingIds.has(id) && !(p.rsvpEvents || []).includes(id) && !declinesOf(p).some((x) => x.eventId === id));
  const titles = Object.fromEntries(evs.map((e) => [e.id, e.title]));
  let people = ps.docs.map((d) => ({ id: d.id, ...d.data() }))
    .map((p) => ({ ...p, unsubscribed: !!p.email && unsub.has(p.email), canEmail: !!p.email && !!p.optIn && !unsub.has(p.email) }))
    .sort((x, y) => `${x.lastName || ""} ${x.firstName || ""}`.localeCompare(`${y.lastName || ""} ${y.firstName || ""}`));

  // The next program, for the text-message invite.
  const nextEv = evs.filter((e) => e.status === "published" && e.rsvpsOpen && !e.happened && e.startsAt && e.startsAt > new Date())
    .sort((x, y) => x.startsAt - y.startsAt)[0];
  async function personalLink(p) {
    if (!p.token) {
      const t = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, "0")).join("");
      await setDoc(doc(db, "people", p.id), { token: t }, { merge: true });
      p.token = t;
    }
    let base = settings.siteUrl || DEFAULTS.siteUrl;
    if (USE_EMULATOR) base = new URL("../", location.href).href;
    return `${base}?g=${p.token}`;
  }
  async function relink(oldId, newId) { // a main person moved to their email key: point their plus-ones at it
    for (const c of people.filter((x) => x.withId === oldId)) {
      await setDoc(doc(db, "people", c.id), { withId: newId }, { merge: true }); c.withId = newId;
    }
  }
  function smsHref(p, link) {
    const when = nextEv ? nextEv.startsAt.toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" }) : "";
    const body = nextEv
      ? `Hi ${p.firstName || ""}! You're invited to ${nextEv.title} on ${when}. RSVP here (your details are filled in): ${link}`
      : `Hi ${p.firstName || ""}! Here's your RSVP link for my music programs (your details are filled in): ${link}`;
    const num = String(p.phone || "").replace(/[^\d+]/g, "");
    const sep = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) ? "&" : "?";
    return `sms:${num}${sep}body=${encodeURIComponent(body)}`;
  }

  let filter = "all";
  const search = h("input", { type: "search", placeholder: "Search name, email or phone" });
  const filters = h("div", { class: "filters" });
  [["all", "Everyone"], ["email", "OK to email"], ["came", "Has attended"], ["never", "Not on record yet"], ["nocontact", "No phone or email"], ["plus", "Plus-ones"], ["remote", "Zoom only"], ["opened", "Opened link, no RSVP"], ["declined", "Can't make it"], ["dups", "Possible duplicates"]].forEach(([k, label]) => {
    const c = h("button", { class: "chip" + (k === filter ? " on" : ""), type: "button" }, label);
    c.addEventListener("click", () => { filter = k; filters.querySelectorAll(".chip").forEach((x) => x.classList.toggle("on", x === c)); render(); });
    filters.append(c);
  });
  const list = h("ul", { class: "rsvp-list" });
  const count = h("h2", {});
  // Attendance grid: one checkbox column per past program, saved on each click.
  let grid = false;
  const gridBox = h("div", { class: "grid-wrap" });
  const gridBtn = h("button", { class: "btn", type: "button" }, "Quick edit grid");
  gridBtn.addEventListener("click", () => { grid = !grid; gridBtn.textContent = grid ? "Back to list" : "Quick edit grid"; gridBtn.classList.toggle("primary", grid); render(); });
  const shortDate = (d) => (d ? d.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "2-digit" } : {}) }) : "?");
  function renderGrid(vis) {
    clear(gridBox);
    // Running count of ticks per program (everyone, not just the filtered rows), next to the room count if you entered one.
    const tally = pastEvs.map((e) => h("div", { class: "tally" }));
    const paintTally = () => pastEvs.forEach((e, i) => {
      const n = people.filter((p) => (p.attendedEvents || []).includes(e.id)).length;
      const room = e.finalAttendance != null ? (e.finalAttendanceHigh ? `${e.finalAttendance}–${e.finalAttendanceHigh}` : String(e.finalAttendance)) : null;
      tally[i].textContent = room ? `${n} of ${room}` : `${n} ticked`;
      tally[i].title = room ? `${n} people ticked; room count ${room}` : `${n} people ticked`;
    });
    paintTally();
    const head = h("tr", {}, h("th", {}, "Name"), h("th", { class: "flag-col" }, "OK to", h("br"), "email"), h("th", { class: "flag-col" }, "Zoom", h("br"), "only"), pastEvs.map((e, i) => h("th", { title: e.title }, shortDate(e.startsAt), h("div", { class: "small muted" }, e.title.length > 14 ? e.title.slice(0, 13) + "…" : e.title), tally[i])));
    // OK to email / Zoom only: one click each, saved right away.
    const flag = (p, key, opts = {}) => {
      const cb = h("input", { type: "checkbox", checked: !!p[key], disabled: !!opts.disabled, title: opts.title || "" });
      cb.addEventListener("change", async () => {
        cb.disabled = true;
        try {
          await setDoc(doc(db, "people", p.id), { [key]: cb.checked, updatedAt: serverTimestamp() }, { merge: true });
          p[key] = cb.checked;
          if (key === "optIn") p.canEmail = !!p.email && p.optIn && !p.unsubscribed;
        } catch (err) { cb.checked = !cb.checked; alertLike(err.message); }
        cb.disabled = false;
      });
      return h("td", { class: "flag-col" }, cb);
    };
    const body = vis.map((p) => {
      const flags = [
        flag(p, "optIn", p.unsubscribed ? { disabled: true, title: "Unsubscribed from emails" } : !p.email ? { title: "No email yet. This takes effect once they have one." } : { title: "OK to email announcements" }),
        flag(p, "remoteOnly", { title: "Zoom/remote only" }),
      ];
      const cells = pastEvs.map((e) => {
        const cb = h("input", { type: "checkbox", checked: (p.attendedEvents || []).includes(e.id), title: `${personName(p)} came to ${e.title}` });
        cb.addEventListener("change", async () => {
          cb.disabled = true;
          try {
            await setDoc(doc(db, "people", p.id), { attendedEvents: cb.checked ? arrayUnion(e.id) : arrayRemove(e.id), updatedAt: serverTimestamp() }, { merge: true });
            const set = new Set(p.attendedEvents || []); if (cb.checked) set.add(e.id); else set.delete(e.id); p.attendedEvents = [...set]; paintTally();
          } catch (err) { cb.checked = !cb.checked; alertLike(err.message); }
          cb.disabled = false;
        });
        return h("td", {}, cb);
      });
      const main = mainOf(p, people);
      return h("tr", {}, h("th", {}, personName(p) || p.email || p.phone, h("div", { class: "small muted" }, [p.group, main ? `plus-one of ${personName(main)}` : null, p.email ? null : "no email"].filter(Boolean).join(" · "))), flags, cells);
    });
    gridBox.append(h("p", { class: "small muted" }, "Tick OK to email, Zoom only, and who came to each program. Each tick saves right away. Use the search box or filters above to narrow the list."),
      h("table", { class: "att-grid" }, h("thead", {}, head), h("tbody", {}, body)));
  }

  function visible() {
    const q = search.value.trim().toLowerCase();
    return people.filter((p) => {
      if (q && !`${p.firstName || ""} ${p.lastName || ""} ${p.email || ""} ${p.phone || ""} ${p.group || ""}`.toLowerCase().includes(q)) return false;
      if (filter === "nocontact") return !p.email && !p.phone && !mainOf(p, people);
      if (filter === "plus") return !!mainOf(p, people);
      if (filter === "remote") return !!p.remoteOnly;
      if (filter === "dups") return dups.has(p.id);
      if (filter === "opened") return openedNoReply(p).length > 0;
      if (filter === "declined") return declinesOf(p).length > 0;
      if (filter === "email") return p.canEmail;
      if (filter === "came") return (p.attendedEvents || []).length > 0;
      if (filter === "never") return !(p.rsvpEvents || []).length && !(p.attendedEvents || []).length;
      return true;
    });
  }

  let dups = new Set();
  function render() {
    dups = dupIds();
    const vis = visible();
    list.hidden = grid; gridBox.hidden = !grid;
    if (grid) renderGrid(vis);
    count.textContent = `People (${vis.length}${vis.length !== people.length ? ` of ${people.length}` : ""})`;
    clear(list);
    if (!vis.length) list.append(h("li", { class: "muted small" }, people.length ? "No matches." : "No one yet. RSVPs with an email appear here automatically, or add someone below."));
    vis.forEach((p) => {
      const rs = (p.rsvpEvents || []).length, came = (p.attendedEvents || []).length;
      const main = mainOf(p, people);
      const comps = main ? [] : companionsOf(p, people);
      const status = [main ? `plus-one of ${personName(main)}` : null, main && !p.email && !p.phone ? null : !p.email && !p.phone ? "no phone or email yet" : !p.email ? "no email yet" : p.unsubscribed ? "unsubscribed" : p.optIn ? "OK to email" : "not opted in"].filter(Boolean).join(" · ");
      const meta = [p.group, p.remoteOnly ? "Zoom only" : null, p.email, fmtPhone(p.phone), status, comps.length ? `brings ${comps.map(personName).join(", ")}` : null,
        rs ? `${rs} RSVP${rs > 1 ? "s" : ""}, came ${came}` : came ? `came ${came}` : main ? null : "not on record yet"].filter(Boolean).join(" · ");
      const link = h("button", { class: "btn small", type: "button", title: "Personal link that fills in their details. Paste it into a text or email." }, "Copy link");
      link.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(await personalLink(p)); link.textContent = "Copied!"; }
        catch (e) { link.textContent = "Copy failed"; console.error(e); }
        setTimeout(() => { link.textContent = "Copy link"; }, 2000);
      });
      let text = null;
      if (p.phone) {
        text = h("button", { class: "btn small primary", type: "button", title: "Open Messages with an invite and their personal link (works on your phone)" }, "Text");
        text.addEventListener("click", async () => {
          try { location.href = smsHref(p, await personalLink(p)); } catch (e) { alertLike(e.message); }
        });
      }
      const edit = h("button", { class: "btn small", type: "button" }, "Edit");
      edit.addEventListener("click", () => fillForm(p));
      const mergeBtn = h("button", { class: "btn small" + (dups.has(p.id) ? " primary" : ""), type: "button", title: "Combine this record with another record for the same person" }, "Merge");
      mergeBtn.addEventListener("click", () => openMerge(p));
      const del = h("button", { class: "btn small danger", type: "button", title: "Delete" }, "×");
      del.addEventListener("click", async () => {
        if (!confirm(`Remove ${p.firstName || p.email || p.phone} from People? (Their RSVPs stay.)`)) return;
        await deleteDoc(doc(db, "people", p.id));
        people = people.filter((x) => x.id !== p.id); render();
      });
      const att = new Set(p.attendedEvents || []);
      const progs = [...new Set([...(p.attendedEvents || []), ...(p.rsvpEvents || [])])].filter((id) => titles[id])
        .map((id) => (att.has(id) ? `✓ ${titles[id]}` : titles[id])).join(", ");
      const md = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      const lastOpen = toDate(p.linkOpenedAt);
      const onr = openedNoReply(p);
      const linkInfo = lastOpen ? `Opened link ${md(lastOpen)}${p.linkOpens > 1 ? ` (${p.linkOpens} times)` : ""}${onr.length ? `, no RSVP yet for ${onr.map((id) => titles[id]).join(", ")}` : ""}` : null;
      const decl = declinesOf(p).filter((x) => titles[x.eventId]).map((x) => `${titles[x.eventId]} (${DECLINE_LABELS[x.reason] || x.reason}${x.reason === "other" && x.otherText ? `: “${x.otherText}”` : ""})`).join("; ");
      list.append(h("li", { class: "rsvp-row" },
        h("div", { class: "who" }, h("div", { class: "name" }, `${p.firstName || ""} ${p.lastName || ""}`.trim() || p.email || p.phone),
          h("div", { class: "meta" }, meta), progs ? h("div", { class: "meta" }, progs) : null,
          decl ? h("div", { class: "meta declined-note" }, `Can't make it: ${decl}`) : null,
          linkInfo ? h("div", { class: "meta" }, linkInfo) : null,
          p.notes ? h("div", { class: "meta" }, `Note: ${p.notes}`) : null),
        h("div", { class: "row-actions" }, text, main && !p.email && !p.phone ? null : link, edit, mergeBtn, del)));
    });
  }
  search.addEventListener("input", render);

  // Add / edit form
  const f = {
    firstName: h("input", { placeholder: "First" }), lastName: h("input", { placeholder: "Last" }),
    email: h("input", { type: "email", placeholder: "Email" }), phone: h("input", { type: "tel", placeholder: "Phone (for texting)" }),
    notes: h("input", { placeholder: "Notes (e.g. how you know them)" }),
    group: h("input", { placeholder: "Unit or group (e.g. 1604, Family, Friends 3)" }),
    optIn: h("input", { type: "checkbox", checked: true }),
    withName: h("input", { placeholder: "Plus-one of (main person's name, optional)", list: "people-names", autocomplete: "off" }),
    remoteOnly: h("input", { type: "checkbox" }),
  };
  const pastEvs = evs.filter((e) => e.status === "published" && (e.happened || (e.startsAt && e.startsAt < new Date()))).sort((a, b) => a.startsAt - b.startsAt);
  const pastBoxes = pastEvs.map((e) => ({ id: e.id, cb: h("input", { type: "checkbox" }) }));
  const pastField = pastEvs.length ? h("div", { class: "field" }, h("div", { class: "small muted" }, "Came to (past programs you know they attended):"),
    h("div", { class: "filters" }, pastBoxes.map((x, i) => h("label", { class: "check" }, x.cb, h("span", {}, pastEvs[i].title))))) : null;
  const namesList = h("datalist", { id: "people-names" });
  const fillNames = () => { clear(namesList); people.filter((x) => !mainOf(x, people)).forEach((x) => namesList.append(h("option", { value: personName(x) }))); };
  const msg = h("p", { class: "small" });
  const save = h("button", { class: "btn primary", type: "submit" }, "Save person");
  const formTitle = h("h3", {}, "Add a potential attendee");
  let editingId = null;
  function fillForm(p) {
    editingId = p.id;
    formTitle.textContent = `Edit ${p.firstName || p.email || p.phone}`;
    f.firstName.value = p.firstName || ""; f.lastName.value = p.lastName || ""; f.email.value = p.email || "";
    updSave();
    f.phone.value = fmtPhone(p.phone) || ""; f.notes.value = p.notes || ""; f.group.value = p.group || ""; f.optIn.checked = !!p.optIn; f.remoteOnly.checked = !!p.remoteOnly;
    const m = mainOf(p, people); f.withName.value = m ? personName(m) : p.withName || "";
    pastBoxes.forEach((x) => { x.cb.checked = (p.attendedEvents || []).includes(x.id); });
    form.scrollIntoView({ behavior: "smooth" });
  }
  const form = h("form", { class: "form panel" }, formTitle,
    h("div", { class: "grid2" }, f.firstName, f.lastName), h("div", { class: "grid2" }, f.email, f.phone), h("div", { class: "grid2" }, f.group, f.notes),
    f.withName, namesList, pastField,
    h("label", { class: "check" }, f.optIn, h("span", {}, "OK to email announcements")),
    h("label", { class: "check" }, f.remoteOnly, h("span", {}, "Zoom/remote only (doesn't come in person; skipped by invite emails for in-person-only programs)")),
    h("p", { class: "small muted" }, "Only a name is required. Add a phone to use Text, or an email for invite emails. For a plus-one, fill in \"Plus-one of\" and they come along on that person's RSVP, with their own attendance check-off. When someone RSVPs from your link, the email they enter is saved here."),
    msg, save);
  // Save stays grey until something is typed.
  const textFields = ["firstName", "lastName", "email", "phone", "notes", "group", "withName"];
  const updSave = () => { save.disabled = !editingId && !textFields.some((k) => f[k].value.trim()); };
  textFields.forEach((k) => f[k].addEventListener("input", updSave));
  updSave();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = f.email.value.trim().toLowerCase();
    const phone = fmtPhone(f.phone.value.trim());
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { msg.className = "small error"; msg.textContent = "That email doesn't look right."; return; }
    const withText = f.withName.value.trim();
    const mainP = withText ? people.find((x) => x.id !== editingId && normName(personName(x)) === normName(withText)) : null;
    if (withText && !mainP) { msg.className = "small error"; msg.textContent = `No one named "${withText}" in People. Pick a name from the list.`; return; }
    if (!email && !phone && !f.firstName.value.trim() && !f.lastName.value.trim()) { msg.className = "small error"; msg.textContent = "Add at least a name."; return; }
    // People with an email are keyed by it (so RSVPs match up); phone-only people get a random id.
    const id = email ? await emailKey(email)
      : editingId || "p_" + [...crypto.getRandomValues(new Uint8Array(10))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const prev = editingId ? people.find((x) => x.id === editingId) : null;
    const existing = people.find((x) => x.id === id) || null;
    const data = {
      email: email || null, firstName: f.firstName.value.trim(), lastName: f.lastName.value.trim(), phone: phone || null,
      notes: f.notes.value.trim(), group: f.group.value.trim() || null, optIn: f.optIn.checked, remoteOnly: f.remoteOnly.checked, updatedAt: serverTimestamp(),
      withId: mainP ? mainP.id : null, withName: mainP ? personName(mainP) : null,
      attendedEvents: [...new Set([...((prev || existing || {}).attendedEvents || []).filter((id) => !pastBoxes.some((x) => x.id === id)),
        ...pastBoxes.filter((x) => x.cb.checked).map((x) => x.id)])],
      ...(existing || prev ? {} : { createdAt: serverTimestamp(), addedBy: "admin" }),
    };
    try {
      let base = existing || { id, rsvpEvents: [], attendedEvents: [] };
      if (prev && prev.id !== id) {
        // Phone-only person just got an email: move the record to the email key.
        const { id: _old, unsubscribed: _u, canEmail: _c, ...old } = prev;
        await setDoc(doc(db, "people", id), old, { merge: true });
        await deleteDoc(doc(db, "people", prev.id));
        await relink(prev.id, id);
        base = { ...prev, ...(existing || {}), id };
      }
      await setDoc(doc(db, "people", id), data, { merge: true });
      const merged = { ...base, ...data, id, unsubscribed: !!email && unsub.has(email) };
      merged.canEmail = !!email && merged.optIn && !merged.unsubscribed;
      people = [...people.filter((x) => x.id !== id && (!prev || x.id !== prev.id)), merged].sort((x, y) => `${x.lastName} ${x.firstName}`.localeCompare(`${y.lastName} ${y.firstName}`));
      msg.className = "small ok-note"; msg.textContent = existing || prev ? "Updated." : "Added.";
      Object.values(f).forEach((i) => { if (i.type === "checkbox") i.checked = true; else i.value = ""; });
      f.remoteOnly.checked = false;
      pastBoxes.forEach((x) => { x.cb.checked = false; });
      formTitle.textContent = "Add a potential attendee";
      editingId = null;
      render(); fillNames(); updSave();
    } catch (err) { msg.className = "small error"; msg.textContent = err.message; }
  });

  const dl = h("button", { class: "btn primary", type: "button" }, "Download CSV (shown)");
  dl.addEventListener("click", () => {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = visible().map((p) => [p.firstName, p.lastName, p.group, (mainOf(p, people) ? personName(mainOf(p, people)) : ""), p.remoteOnly ? "yes" : "", p.email, fmtPhone(p.phone), p.canEmail ? "yes" : "no",
      (p.rsvpEvents || []).length, (p.attendedEvents || []).length, [...new Set(p.rsvpEvents || [])].map((id) => titles[id] || id).join("; "), p.notes].map(q).join(","));
    const csv = ["First,Last,Unit/group,Plus-one of,Zoom only,Email,Phone,OK to email,RSVPs,Attended,Programs,Notes", ...rows].join("\r\n");
    const a = h("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: "people.csv" });
    document.body.append(a); a.click(); a.remove();
  });
  const copy = h("button", { class: "btn", type: "button" }, "Copy emails (OK to email)");
  copy.addEventListener("click", async () => {
    const emails = people.filter((p) => p.canEmail).map((p) => p.email).join(", ");
    try { await navigator.clipboard.writeText(emails); copy.textContent = "Copied!"; } catch { copy.textContent = "Copy failed"; }
  });

  // ---- Merge: one person, two records (e.g. you entered them by hand for past attendance, then they RSVP'd).
  const phoneKey = (x) => String(x || "").replace(/\D/g, "").slice(-10);
  function looksSame(a, b) {
    if (a.id === b.id || a.withId === b.id || b.withId === a.id) return false;
    if (a.email && b.email) return false; // two different emails: two people, or you'd have one record already
    if (phoneKey(a.phone).length >= 7 && phoneKey(a.phone) === phoneKey(b.phone)) return true;
    const la = normName(a.lastName), lb = normName(b.lastName);
    const fa = normName(a.firstName).split(" ")[0] || "", fb = normName(b.firstName).split(" ")[0] || "";
    if (!la || la !== lb || !fa || !fb) return false;
    return sameFirstName(fa, fb) || (Math.min(fa.length, fb.length) >= 3 && (fa.startsWith(fb) || fb.startsWith(fa)));
  }
  function dupIds() {
    const s = new Set();
    for (let i = 0; i < people.length; i++) for (let j = i + 1; j < people.length; j++) {
      if (looksSame(people[i], people[j])) { s.add(people[i].id); s.add(people[j].id); }
    }
    return s;
  }
  const label = (p) => personName(p) || p.email || fmtPhone(p.phone) || "(no name)";
  const mergeBox = h("div", { class: "panel merge-panel", hidden: true });
  const closeMerge = () => { clear(mergeBox); mergeBox.hidden = true; };

  function openMerge(a) {
    clear(mergeBox); mergeBox.hidden = false;
    const q = h("input", { type: "search", placeholder: "Search for the other record by name, email or phone" });
    const picks = h("ul", { class: "rsvp-list" });
    const paint = () => {
      const t = q.value.trim().toLowerCase();
      const others = people.filter((x) => x.id !== a.id);
      const hits = t ? others.filter((x) => `${personName(x)} ${x.email || ""} ${x.phone || ""} ${x.group || ""}`.toLowerCase().includes(t)).slice(0, 10)
        : others.filter((x) => looksSame(a, x));
      clear(picks);
      if (!hits.length) picks.append(h("li", { class: "muted small" }, t ? "No matches." : "No likely matches. Search by name above."));
      hits.forEach((b) => {
        const pick = h("button", { class: "btn small primary", type: "button" }, "Compare");
        pick.addEventListener("click", () => compare(a, b));
        picks.append(h("li", { class: "rsvp-row" },
          h("div", { class: "who" }, h("div", { class: "name" }, label(b)),
            h("div", { class: "meta" }, [b.group, b.email, fmtPhone(b.phone), `${(b.rsvpEvents || []).length} RSVPs, came ${(b.attendedEvents || []).length}`].filter(Boolean).join(" · "))),
          h("div", { class: "row-actions" }, pick)));
      });
    };
    q.addEventListener("input", paint);
    const cancel = h("button", { class: "btn", type: "button" }, "Cancel");
    cancel.addEventListener("click", closeMerge);
    mergeBox.append(h("h3", {}, `Merge ${label(a)} with…`),
      h("p", { class: "small muted" }, "Pick the other record for the same person. You'll see both side by side before anything changes."),
      h("div", { class: "field" }, q), h("p", { class: "small" }, q.value ? "" : "Likely matches:"), picks, h("div", { class: "btn-row" }, cancel));
    paint();
    mergeBox.scrollIntoView({ behavior: "smooth" });
  }

  function compare(a, b) {
    clear(mergeBox);
    // The record with the email has to be the one kept: RSVPs find people by their email.
    const forced = a.email && !b.email ? a : b.email && !a.email ? b : null;
    const score = (x) => (x.rsvpEvents || []).length * 10 + (x.attendedEvents || []).length;
    let keep = forced || (score(b) > score(a) ? b : a);
    const choice = {}; // field -> "a" | "b"
    const plusOf = (x) => { const m = mainOf(x, people); return m && m.id !== a.id && m.id !== b.id ? m : null; };
    const fields = [
      ["firstName", "First name", (x) => x.firstName || ""],
      ["lastName", "Last name", (x) => x.lastName || ""],
      ["phone", "Phone", (x) => fmtPhone(x.phone) || ""],
      ["group", "Unit / group", (x) => x.group || ""],
      ["optIn", "OK to email", (x) => (x.optIn ? "yes" : "no")],
      ["remoteOnly", "Zoom only", (x) => (x.remoteOnly ? "yes" : "no")],
      ["plusOf", "Plus-one of", (x) => (plusOf(x) ? personName(plusOf(x)) : "")],
    ];
    const notes = h("input", { value: [...new Set([a.notes, b.notes, a.email && b.email && a.email !== b.email ? "Other email: (see below)" : null].filter(Boolean))].join(" · ") });
    const table = h("table", { class: "att-grid merge-grid" });
    const summary = h("div", {});
    const go = h("button", { class: "btn primary", type: "button" }, "Merge into one record");
    const msg = h("p", { class: "small" });

    function paint() {
      const drop = keep === a ? b : a;
      if (a.email && b.email && a.email !== b.email) notes.value = notes.value.replace(/Other email: [^·]*?(?= ·|$)/, `Other email: ${drop.email}`);
      clear(table);
      const radio = (name, val, on, txt) => {
        const r = h("input", { type: "radio", name, checked: on });
        r.addEventListener("change", () => { if (name === "mg-keep") keep = val === "a" ? a : b; else choice[name.slice(3)] = val; paint(); });
        return h("label", { class: "check" }, r, h("span", {}, txt));
      };
      table.append(h("thead", {}, h("tr", {}, h("th", {}, ""), ...[a, b].map((x) => h("th", {}, x.addedBy === "rsvp" ? "From their RSVP" : x.addedBy === "admin" ? "Added by you" : "Record")))));
      const tb = h("tbody", {});
      tb.append(h("tr", {}, h("th", {}, "Keep record"),
        ...[["a", a], ["b", b]].map(([k, x]) => h("td", {}, forced ? (forced === x ? "✓ kept (has the email)" : "merged in") : radio("mg-keep", k, keep === x, keep === x ? "kept" : "keep this one")))));
      tb.append(h("tr", {}, h("th", {}, "Email"), h("td", {}, a.email || "—"), h("td", {}, b.email || "—")));
      for (const [k, name, show] of fields) {
        const va = show(a), vb = show(b);
        if (va === vb || !va || !vb) {
          tb.append(h("tr", {}, h("th", {}, name), h("td", { colspan: 2 }, va || vb || "—")));
        } else {
          const cur = choice[k] || (keep === a ? "a" : "b");
          tb.append(h("tr", {}, h("th", {}, name), h("td", {}, radio(`mg-${k}`, "a", cur === "a", va)), h("td", {}, radio(`mg-${k}`, "b", cur === "b", vb))));
        }
      }
      tb.append(h("tr", {}, h("th", {}, "Notes"), h("td", { colspan: 2 }, notes)));
      table.append(tb);

      const att = new Set([...(a.attendedEvents || []), ...(b.attendedEvents || [])]);
      const progs = [...new Set([...att, ...(a.rsvpEvents || []), ...(b.rsvpEvents || [])])].filter((id) => titles[id])
        .map((id) => (att.has(id) ? `✓ ${titles[id]}` : titles[id]));
      const comps = [...new Set([...companionsOf(a, people), ...companionsOf(b, people)])].filter((c) => c.id !== a.id && c.id !== b.id);
      clear(summary).append(...[
        h("p", { class: "small" }, h("strong", {}, "Programs (combined): "), progs.length ? progs.join(", ") : "none yet"),
        comps.length ? h("p", { class: "small" }, h("strong", {}, "Plus-ones (moved to the kept record): "), comps.map(personName).join(", ")) : null,
        h("p", { class: "small muted" }, "Their RSVPs, plus-ones and texted/invited history move to the kept record, and both of their personal links keep working. The other record is then removed.")].filter(Boolean));
    }

    function valueOf(k) {
      const x = (choice[k] || (keep === a ? "a" : "b")) === "a" ? a : b, y = x === a ? b : a;
      if (k === "plusOf") return plusOf(x) || plusOf(y);
      if (k === "optIn" || k === "remoteOnly") return x[k] != null ? !!x[k] : !!y[k];
      return x[k] || y[k] || (k === "firstName" || k === "lastName" ? "" : null);
    }

    go.addEventListener("click", async () => {
      const drop = keep === a ? b : a;
      if (!confirm(`Merge "${label(drop)}" into "${label(keep)}"? This can't be undone (the nightly backup has the old records).`)) return;
      go.disabled = true; msg.className = "small"; msg.textContent = "Merging…";
      try {
        const strip = ({ id, unsubscribed, canEmail, ...rest }) => rest;
        const K = strip(keep), D = strip(drop);
        const uni = (k) => [...new Set([...(K[k] || []), ...(D[k] || [])])];
        const ms = (t) => (t && t.toMillis ? t.toMillis() : Infinity);
        const main = valueOf("plusOf");
        const out = {
          ...D, ...K,
          email: keep.email || null,
          firstName: valueOf("firstName"), lastName: valueOf("lastName"), phone: fmtPhone(valueOf("phone")), group: valueOf("group"),
          optIn: valueOf("optIn"), remoteOnly: valueOf("remoteOnly"),
          withId: main ? main.id : null, withName: main ? personName(main) : null,
          notes: notes.value.trim() || null,
          rsvpEvents: uni("rsvpEvents"), attendedEvents: uni("attendedEvents"), invitedEvents: uni("invitedEvents"),
          texted: { ...(D.texted || {}), ...(K.texted || {}) },
          opened: { ...(D.opened || {}), ...(K.opened || {}) },
          linkOpens: (Number(K.linkOpens) || 0) + (Number(D.linkOpens) || 0),
          token: K.token || D.token || null,
          oldTokens: [...new Set([...(K.oldTokens || []), ...(D.oldTokens || []), K.token && D.token ? D.token : null].filter(Boolean))],
          mergedFrom: [...new Set([...(K.mergedFrom || []), ...(D.mergedFrom || []), drop.id])],
          updatedAt: serverTimestamp(),
        };
        const first = ms(K.createdAt) <= ms(D.createdAt) ? K.createdAt : D.createdAt;
        if (first) out.createdAt = first;
        if (!out.texted || !Object.keys(out.texted).length) delete out.texted;
        if (!Object.keys(out.opened).length) delete out.opened;
        if (!out.linkOpens) delete out.linkOpens;
        if (ms(D.linkOpenedAt) !== Infinity && (ms(K.linkOpenedAt) === Infinity || ms(D.linkOpenedAt) > ms(K.linkOpenedAt))) out.linkOpenedAt = D.linkOpenedAt;
        Object.keys(out).forEach((k) => out[k] === undefined && delete out[k]);
        // Everything that points at the record being removed.
        const [byId, byComp, byEmail] = await Promise.all([
          getDocs(query(collection(db, "rsvps"), where("personId", "==", drop.id))),
          getDocs(query(collection(db, "rsvps"), where("companionsAttended", "array-contains", drop.id))),
          drop.email && drop.email !== keep.email ? getDocs(query(collection(db, "rsvps"), where("email", "==", drop.email))) : Promise.resolve({ docs: [] }),
        ]);
        const b2 = writeBatch(db);
        b2.set(doc(db, "people", keep.id), out);
        const repoint = new Map();
        [...byId.docs, ...byEmail.docs].forEach((d) => repoint.set(d.id, { ref: d.ref, data: { personId: keep.id } }));
        byComp.docs.forEach((d) => {
          const ca = [...new Set((d.data().companionsAttended || []).map((x) => (x === drop.id ? keep.id : x)))];
          repoint.set(d.id, { ref: d.ref, data: { ...(repoint.get(d.id) || {}).data, companionsAttended: ca } });
        });
        repoint.forEach(({ ref, data }) => b2.update(ref, data));
        const moved = people.filter((x) => x.withId === drop.id && x.id !== keep.id);
        moved.forEach((c) => b2.update(doc(db, "people", c.id), { withId: keep.id, withName: personName(out), updatedAt: serverTimestamp() }));
        b2.delete(doc(db, "people", drop.id));
        await b2.commit();
        // "Can't make it" replies follow the kept record (best effort).
        try {
          const dq = await getDocs(query(collection(db, "declines"), where("personId", "==", drop.id)));
          for (const d of dq.docs) await updateDoc(d.ref, { personId: keep.id });
          declines.forEach((x) => { if (x.personId === drop.id) x.personId = keep.id; });
        } catch (e) { console.warn("declines not re-pointed", e); }
        // Update the list in place.
        const merged = { ...out, id: keep.id, updatedAt: new Date(), unsubscribed: !!out.email && unsub.has(out.email) };
        merged.canEmail = !!merged.email && !!merged.optIn && !merged.unsubscribed;
        moved.forEach((c) => { c.withId = keep.id; c.withName = personName(out); });
        people = [...people.filter((x) => x.id !== keep.id && x.id !== drop.id), merged]
          .sort((x, y) => `${x.lastName || ""} ${x.firstName || ""}`.localeCompare(`${y.lastName || ""} ${y.firstName || ""}`));
        clear(mergeBox).append(h("p", { class: "small ok-note" }, `Merged. ${label(merged)} now has ${merged.rsvpEvents.length} RSVP${merged.rsvpEvents.length === 1 ? "" : "s"} and came to ${merged.attendedEvents.length} program${merged.attendedEvents.length === 1 ? "" : "s"}.`
          + (repoint.size ? ` ${repoint.size} RSVP${repoint.size > 1 ? "s" : ""} re-pointed.` : "") + (moved.length ? ` ${moved.length} plus-one${moved.length > 1 ? "s" : ""} moved.` : "")));
        setTimeout(closeMerge, 6000);
        render(); fillNames();
      } catch (err) { go.disabled = false; msg.className = "small error"; msg.textContent = err.message; }
    });

    const back = h("button", { class: "btn", type: "button" }, "Back");
    back.addEventListener("click", () => openMerge(a));
    const cancel = h("button", { class: "btn", type: "button" }, "Cancel");
    cancel.addEventListener("click", closeMerge);
    paint();
    mergeBox.append(h("h3", {}, "Merge these two records"),
      h("p", { class: "small muted" }, "Where they differ, tick the one to keep. Attendance, RSVPs and plus-ones from both are combined."),
      h("div", { class: "grid-wrap" }, table), summary, msg, h("div", { class: "btn-row" }, back, cancel, go));
    mergeBox.scrollIntoView({ behavior: "smooth" });
  }

  const importPanel = buildImport();
  const couplesPanel = buildCouples();

  clear(root).append(
    h("div", { class: "panel" }, count,
      nextEv ? h("p", { class: "small" }, "Text buttons here invite to ", h("strong", {}, nextEv.title), ` (${nextEv.startsAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}), the next open program. To text in batches and see who has RSVP'd, use Invite by text on the event.`) : null,
      h("p", { class: "small muted" }, "Filled in automatically from RSVPs, plus anyone you add or import. \"Text\" opens Messages on your phone with an invite and their personal link (it fills in their details). \"Copy link\" copies just the link. To email everyone about a program, use Invite people on the event."),
      h("div", { class: "btn-row" }, gridBtn, dl, copy),
      h("div", { class: "field" }, search), filters, list, gridBox),
    mergeBox, form, importPanel, couplesPanel);
  render(); fillNames();

  // ---- Couples: suggest pairs to link, so one gets the invite and the other comes as their plus-one.
  function buildCouples() {
    const out = h("div", {});
    const msg = h("p", { class: "small" });
    const find = h("button", { class: "btn", type: "button" }, "Find couples");
    const hasContact = (p) => (p.email ? 2 : 0) + (p.phone ? 1 : 0) + ((p.rsvpEvents || []).length ? 1 : 0);
    find.addEventListener("click", () => {
      clear(out); msg.textContent = "";
      const solo = people.filter((p) => !mainOf(p, people) && !companionsOf(p, people).length);
      const last = (p) => normName(p.lastName);
      const pairs = []; const used = new Set();
      const add = (a, b, why, on) => {
        if (used.has(a.id) || used.has(b.id)) return;
        used.add(a.id); used.add(b.id);
        const [main, plus] = hasContact(b) > hasContact(a) ? [b, a] : [a, b];
        pairs.push({ main, plus, why, on });
      };
      // 1) Same last name and same unit/group: very likely a couple. Ticked.
      for (const a of solo) for (const b of solo)
        if (a.id < b.id && a.group && a.group === b.group && last(a) && last(a) === last(b)) add(a, b, `same last name, ${a.group}`, true);
      // 2) Exactly two people left in a unit/group: maybe a couple. Unticked.
      const byGroup = new Map();
      solo.filter((p) => p.group && !used.has(p.id)).forEach((p) => byGroup.set(p.group, [...(byGroup.get(p.group) || []), p]));
      for (const [g, ps] of byGroup) if (ps.length === 2) add(ps[0], ps[1], `the only two in ${g}`, false);
      // 3) Same last name, no group: unticked.
      for (const a of solo) for (const b of solo)
        if (a.id < b.id && !a.group && !b.group && last(a) && last(a) === last(b)) add(a, b, "same last name", false);
      if (!pairs.length) { out.append(h("p", { class: "small muted" }, "No likely couples found.")); return; }
      const list = h("ul", { class: "rsvp-list" });
      const paint = () => {
        clear(list);
        pairs.forEach((pr) => {
          const cb = h("input", { type: "checkbox", checked: pr.on });
          cb.addEventListener("change", () => { pr.on = cb.checked; go.textContent = `Link ${pairs.filter((x) => x.on).length} couples`; });
          const swap = h("button", { class: "btn small", type: "button", title: "Switch who gets the invite" }, "⇄ Switch");
          swap.addEventListener("click", () => { [pr.main, pr.plus] = [pr.plus, pr.main]; paint(); });
          list.append(h("li", { class: "rsvp-row" },
            h("label", { class: "check" }, cb, h("span", {}, h("strong", {}, personName(pr.main)), " gets the invite, ", h("strong", {}, personName(pr.plus)), " comes as plus-one",
              h("br"), h("span", { class: "small muted" }, pr.why))),
            h("div", { class: "row-actions" }, swap)));
        });
      };
      const go = h("button", { class: "btn primary", type: "button" }, `Link ${pairs.filter((x) => x.on).length} couples`);
      go.addEventListener("click", async () => {
        const pick = pairs.filter((x) => x.on); if (!pick.length) return;
        go.disabled = true;
        try {
          for (let i = 0; i < pick.length; i += 400) {
            const b = writeBatch(db);
            pick.slice(i, i + 400).forEach((pr) => b.set(doc(db, "people", pr.plus.id), { withId: pr.main.id, withName: personName(pr.main), updatedAt: serverTimestamp() }, { merge: true }));
            await b.commit();
          }
          pick.forEach((pr) => { pr.plus.withId = pr.main.id; pr.plus.withName = personName(pr.main); });
          clear(out); msg.className = "small ok-note"; msg.textContent = `Linked ${pick.length} couples. To undo one, Edit the plus-one and clear "Plus-one of".`;
          render(); fillNames();
        } catch (e) { msg.className = "small error"; msg.textContent = e.message; go.disabled = false; }
      });
      paint();
      out.append(h("p", { class: "small muted" }, `${pairs.length} possible couples. Same last name in the same unit is ticked; the others are guesses for you to check. The person with a phone or email gets the invite; use Switch to change that.`),
        list, h("div", { class: "btn-row" }, go));
    });
    return h("details", { class: "panel" }, h("summary", { style: { cursor: "pointer", fontWeight: 600 } }, "Link couples"),
      h("p", { class: "small muted" }, "Pairs up people on your list who look like couples. One gets the invite and the other becomes their plus-one, so they still get their own attendance check-off."),
      h("div", { class: "btn-row" }, find), msg, out);
  }

  // ---- Import: paste your invite list, then optionally match phone contacts (.vcf) by name.
  function buildImport() {
    const norm = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    const fullName = (p) => norm(`${p.firstName || ""} ${p.lastName || ""}`);
    const plusOne = /\b(guest|wife|husband|husb|mom|dad|mother|father|son|daughter|friend|partner)\b|'s\b/i;
    const newId = () => "p_" + [...crypto.getRandomValues(new Uint8Array(10))].map((x) => x.toString(16).padStart(2, "0")).join("");

    // Step 1: paste
    const ta = h("textarea", { rows: 8, placeholder: "Paste from your sheet: select the Name and Unit columns (or Count, Name, Unit), copy, and paste here." });
    const prevBtn = h("button", { class: "btn", type: "button" }, "Preview");
    const preview = h("div", {});
    const imMsg = h("p", { class: "small" });
    prevBtn.addEventListener("click", () => {
      const existing = new Set(people.map(fullName));
      const relWord = /\s*\b(guest|wife|husband|husb|mom|dad|mother|father|son|daughter|friend|partner)\b\.?\s*/ig;
      const seen = new Set();
      const rows = [];
      for (const line of ta.value.split(/\r?\n/)) {
        let cols = line.split("\t").map((c) => c.trim());
        if (cols.length > 1 && /^\d+$/.test(cols[0])) cols = cols.slice(1); // drop the Count column
        const name = (cols[0] || "").replace(/\s+/g, " ").trim();
        if (!name || /^(name|count)$/i.test(name)) continue;
        const group = (cols[1] || "").trim();
        const key = norm(name);
        const dup = existing.has(key) || seen.has(key);
        seen.add(key);
        const po = plusOne.test(name);
        rows.push({ name, group: group === "?" ? "" : group, dup, po, on: !dup, id: newId() });
      }
      // Link each plus-one to the person they come with: "Dante Wife" -> Dante, "Victoria's Michael" -> Victoria.
      // Prefer the nearest row above it in your list, then anyone already in People.
      rows.forEach((r, i) => {
        if (!r.po) return;
        const base = norm(r.name.includes("'s ") ? r.name.split("'s ")[0] : r.name.replace(relWord, " "));
        if (!base) return;
        const starts = (n) => n === base || n.startsWith(base + " ");
        for (let j = i - 1; j >= 0 && !r.main; j--) if (!rows[j].po && starts(norm(rows[j].name))) r.main = { id: rows[j].dup ? null : rows[j].id, name: rows[j].name, row: rows[j] };
        if (!r.main) { const pm = people.filter((x) => !x.withId && starts(fullName(x))); if (pm.length === 1) r.main = { id: pm[0].id, name: personName(pm[0]) }; }
        if (r.main && !r.main.id) { const pm = people.find((x) => fullName(x) === norm(r.main.name)); r.main.id = pm ? pm.id : null; }
        if (!r.main || !r.main.id) { r.main = null; r.on = false; }
      });
      clear(preview);
      if (!rows.length) { imMsg.className = "small error"; imMsg.textContent = "Nothing to import. Paste the Name (and Unit) columns first."; return; }
      const list = h("ul", { class: "rsvp-list" });
      rows.forEach((r) => {
        const cb = h("input", { type: "checkbox", checked: r.on });
        cb.addEventListener("change", () => { r.on = cb.checked; upd(); });
        const why = r.dup ? "already in People" : r.po ? (r.main ? `plus-one of ${r.main.name}` : "looks like a plus-one, but I couldn't tell whose: unticked") : "";
        list.append(h("li", { class: "rsvp-row" }, h("label", { class: "check" }, cb, h("span", {}, h("strong", {}, r.name), r.group ? ` · ${r.group}` : "")),
          why ? h("span", { class: "small muted" }, why) : null));
      });
      const go = h("button", { class: "btn primary", type: "button" });
      const upd = () => { go.textContent = `Import ${rows.filter((r) => r.on).length} people`; };
      upd();
      go.addEventListener("click", async () => {
        const pick = rows.filter((r) => r.on);
        if (!pick.length) return;
        go.disabled = true;
        try {
          for (let i = 0; i < pick.length; i += 400) {
            const b = writeBatch(db);
            pick.slice(i, i + 400).forEach((r) => {
              const [first, ...rest] = r.name.split(" ");
              const main = r.po && r.main && (!r.main.row || r.main.row.on || r.main.row.dup) ? r.main : null;
              const rec = { firstName: first, lastName: rest.join(" "), group: r.group || null, email: null, phone: null, notes: "", optIn: !main,
                withId: main ? main.id : null, withName: main ? main.name : null,
                rsvpEvents: [], attendedEvents: [], addedBy: "import", createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
              const id = r.id;
              b.set(doc(db, "people", id), rec);
              people.push({ ...rec, id, unsubscribed: false, canEmail: false });
            });
            await b.commit();
          }
          people.sort((x, y) => `${x.lastName || ""} ${x.firstName || ""}`.localeCompare(`${y.lastName || ""} ${y.firstName || ""}`));
          imMsg.className = "small ok-note"; imMsg.textContent = `Imported ${pick.length}. Next: add phone numbers (step 2) or use Copy link for each person.`;
          clear(preview); ta.value = ""; render(); fillNames();
        } catch (e) { imMsg.className = "small error"; imMsg.textContent = e.message; go.disabled = false; }
      });
      preview.append(h("p", { class: "small muted" }, `${rows.length} rows. Untick anyone you don't want. Plus-ones like "Dante Wife" are linked to the person they come with, so you can check off their attendance; they don't get their own invite.`), list, h("div", { class: "btn-row" }, go));
    });

    // Step 2: phone contacts (.vcf). Parsed here in your browser; only matched people get updated.
    const vcf = h("input", { type: "file", accept: ".vcf,text/vcard,text/x-vcard" });
    const vPrev = h("div", {});
    vcf.addEventListener("change", async () => {
      const file = vcf.files[0]; if (!file) return;
      const text = (await file.text()).replace(/\r?\n[ \t]/g, ""); // unfold long lines
      const cards = text.split(/BEGIN:VCARD/i).slice(1).map((c) => {
        const lines = c.split(/\r?\n/);
        const val = (re) => lines.filter((l) => re.test(l)).map((l) => l.slice(l.indexOf(":") + 1).trim()).filter(Boolean);
        let fn = val(/^FN[;:]/i)[0] || "";
        const n = (val(/^N[;:]/i)[0] || "").split(";");
        if (!fn) fn = `${n[1] || ""} ${n[0] || ""}`.trim();
        const org = (val(/^ORG[;:]/i)[0] || "").replace(/;/g, " ");
        const nick = val(/^NICKNAME[;:]/i)[0] || "";
        const tels = lines.filter((l) => /^(item\d+\.)?TEL[;:]/i.test(l));
        const cell = tels.find((l) => /CELL|IPHONE|MOBILE/i.test(l)) || tels[0];
        const phone = cell ? fmtPhone(cell.slice(cell.indexOf(":") + 1).replace(/^tel:/i, "").trim()) : "";
        const email = (val(/^(item\d+\.)?EMAIL[;:]/i)[0] || "").toLowerCase();
        fn = fn.replace(/\\,/g, ",");
        // Every word in the contact's name, nickname, structured name and company, so "John & Mary Smith",
        // "Smith, John", middle names and names filed under a company can still be found.
        const words = new Set(norm(`${fn} ${nick} ${n.slice(0, 3).join(" ")} ${org}`).split(" ").filter((w) => w && w !== "and"));
        const parts = norm(fn).split(" ");
        return { fn, key: norm(fn), first: parts[0], last: norm(n[0] || "") || parts[parts.length - 1], words, phone, email };
      }).filter((c) => c.key && (c.phone || c.email));
      const byFull = new Map(); const byFirst = new Map();
      cards.forEach((c) => { byFull.set(c.key, [...(byFull.get(c.key) || []), c]); byFirst.set(c.first, [...(byFirst.get(c.first) || []), c]); });
      const sameFirst = sameFirstName;
      const dist = (a, b) => { // edit distance, for small spelling slips like Mathieson / Matheson
        const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
        for (let j = 1; j <= b.length; j++) d[0][j] = j;
        for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
          d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        return d[a.length][b.length];
      };
      const close = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && dist(a, b) <= (Math.min(a.length, b.length) >= 7 ? 2 : 1));
      const one = (arr) => (arr.length === 1 ? arr[0] : null);
      const matches = []; const missing = [];
      for (const p of people) {
        if (p.phone && p.email) continue;
        if (mainOf(p, people)) continue; // plus-ones don't need their own contact details
        const k = fullName(p); if (!k) continue;
        const pw = k.split(" "); const pf = pw[0]; const pl = p.lastName ? norm(p.lastName).split(" ").pop() : "";
        let c = null; let sure = false; let why = "";
        if ((byFull.get(k) || []).length === 1) { c = byFull.get(k)[0]; sure = true; }
        else if (pl) {
          // Most to least likely; the first rule that finds exactly one contact wins. All of these are suggestions.
          const tries = [
            ["name found in a longer contact name", (x) => x.words.has(pf) && x.words.has(pl)],
            ["nickname", (x) => x.words.has(pl) && [...x.words].some((w) => sameFirst(pf, w))],
            ["similar spelling", (x) => (close(x.last, pl) && sameFirst(pf, x.first)) || (x.last === pl && close(x.first, pf))],
            ["same last name and first initial", (x) => x.last === pl && x.first[0] === pf[0]],
            ["same last name only", (x) => x.last === pl],
          ];
          for (const [label, test] of tries) { const hit = cards.filter(test); if (hit.length) { c = one(hit); if (c) why = label; break; } }
        } else {
          const hit = cards.filter((x) => sameFirst(pf, x.first));
          c = one(hit); if (c) why = "first name only";
        }
        if (!c) { missing.push(p); continue; }
        const add = { phone: !p.phone && c.phone ? c.phone : null, email: !p.email && c.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email) ? c.email : null };
        if (add.phone || add.email) matches.push({ p, c, add, sure, why, on: sure }); else missing.push(p);
      }
      matches.sort((a, b) => b.sure - a.sure);
      clear(vPrev);
      if (!matches.length) { vPrev.append(h("p", { class: "small muted" }, `Read ${cards.length} contacts. No new matches by name. The people still missing a phone or email can be filled in with Edit.`)); return; }
      const list = h("ul", { class: "rsvp-list" });
      matches.forEach((m) => {
        const cb = h("input", { type: "checkbox", checked: m.on });
        cb.addEventListener("change", () => { m.on = cb.checked; });
        list.append(h("li", { class: "rsvp-row" }, h("label", { class: "check" }, cb,
          h("span", {}, h("strong", {}, `${m.p.firstName || ""} ${m.p.lastName || ""}`.trim()), m.p.group ? ` · ${m.p.group}` : "",
            h("br"), h("span", { class: "small muted" }, `from contact "${m.c.fn}": ${[m.add.phone, m.add.email].filter(Boolean).join(", ")}${m.sure ? "" : ` (suggestion: ${m.why}, check it)`}`)))));
      });
      const apply = h("button", { class: "btn primary", type: "button" }, "Add these numbers and emails");
      apply.addEventListener("click", async () => {
        apply.disabled = true;
        let n = 0;
        for (const m of matches.filter((x) => x.on)) {
          try {
            const data = { updatedAt: serverTimestamp() };
            if (m.add.phone) data.phone = m.add.phone;
            if (m.add.email) data.email = m.add.email;
            if (m.add.email && m.p.id.startsWith("p_")) {
              // Move to the email key so future RSVPs from this email match this person.
              const id = await emailKey(m.add.email);
              const { id: _i, unsubscribed: _u, canEmail: _c, ...old } = m.p;
              await setDoc(doc(db, "people", id), { ...old, ...data }, { merge: true });
              await deleteDoc(doc(db, "people", m.p.id));
              await relink(m.p.id, id);
              Object.assign(m.p, data, { id });
            } else {
              await setDoc(doc(db, "people", m.p.id), data, { merge: true });
              Object.assign(m.p, data);
            }
            m.p.canEmail = !!m.p.email && !!m.p.optIn && !unsub.has(m.p.email);
            n++;
          } catch (e) { console.error(e); }
        }
        clear(vPrev).append(h("p", { class: "small ok-note" }, `Updated ${n} ${n === 1 ? "person" : "people"}. Nothing else from your contacts was saved.`));
        vcf.value = ""; render();
      });
      const sure = matches.filter((m) => m.sure).length;
      vPrev.append(h("p", { class: "small muted" }, `Read ${cards.length} contacts. ${sure} exact name ${sure === 1 ? "match is" : "matches are"} ticked. ${matches.length - sure} ${matches.length - sure === 1 ? "suggestion is" : "suggestions are"} unticked: tick the ones that are right.`), list, h("div", { class: "btn-row" }, apply),
        missing.length ? h("details", {}, h("summary", { class: "small" }, `${missing.length} people with no match in your contacts`),
          h("p", { class: "small muted" }, "Add these by hand: click Edit on the person and type the phone or email, or use the \"No phone or email\" filter above."),
          h("p", { class: "small" }, missing.map((p) => `${p.firstName || ""} ${p.lastName || ""}`.trim()).join(", "))) : null);
    });

    return h("details", { class: "panel" }, h("summary", { style: { cursor: "pointer", fontWeight: 600 } }, "Import your invite list"),
      h("h3", {}, "1. Paste your list"),
      h("p", { class: "small muted" }, "In your Google Sheet, select the Name and Unit columns (rows of people only), copy, and paste below. Each person becomes a People record with their unit or group. Use Copy link to send their personal RSVP link from your own phone."),
      ta, h("div", { class: "btn-row" }, prevBtn), imMsg, preview,
      h("h3", {}, "2. Fill in phone numbers and emails from your contacts (optional)"),
      h("p", { class: "small muted" }, "Export your contacts as a vCard (.vcf) file and choose it here. It's read only inside this page: only people already on your list who match by name get a phone or email added. Nothing else from your contacts is saved."),
      vcf, vPrev);
  }
}

// ---------------- View-only (concierge) ----------------

async function showViewer() {
  nav.hidden = true; signoutBtn.hidden = false;
  clear(root).append(h("p", { class: "muted" }, "Loading…"));
  const snap = await getDocs(query(collection(db, "events"), where("status", "==", "published")));
  const now = Date.now() - 6 * 3600 * 1000;
  const evs = snap.docs.map((d) => ({ id: d.id, ...d.data(), startsAt: toDate(d.data().startsAt) }))
    .filter((e) => !e.happened && e.startsAt && e.startsAt.getTime() > now).sort((a, b) => a.startsAt - b.startsAt);
  if (!evs.length) { clear(root).append(h("div", { class: "panel" }, h("h2", {}, "RSVPs"), h("p", { class: "muted" }, "No upcoming programs right now."))); return; }
  const pick = h("select", {}, evs.map((e) => h("option", { value: e.id }, `${fmtShortDate(e.startsAt)} · ${e.title}`)));
  const body = h("div", {});
  function show(id) {
    stopRsvpListener();
    clear(body).append(h("p", { class: "muted" }, "Loading…"));
    unsubRsvps = onSnapshot(query(collection(db, "rsvps"), where("eventId", "==", id)), (rs) => {
      const rows = rs.docs.map((d) => ({ ...d.data(), source: srcOf(d.data()) }));
      const list = h("ul", { class: "rsvp-list" });
      rows.sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`)).forEach((r) => list.append(
        h("li", { class: "rsvp-row" }, h("div", { class: "who" },
          h("div", { class: "name" }, `${r.firstName} ${r.lastName || ""}`.trim(), r.partySize > 1 ? ` (party of ${r.partySize})` : ""),
          h("div", { class: "meta" }, [r.mode === "zoom" ? "Zoom" : "In person", sourceLabel(r.source)].join(" · "))))));
      clear(body).append(headcount(rows), h("h3", {}, "Names"), rows.length ? list : h("p", { class: "muted" }, "No RSVPs yet."));
    });
  }
  pick.addEventListener("change", () => show(pick.value));
  clear(root).append(h("div", { class: "panel" }, h("h2", {}, "RSVPs (view only)"),
    h("p", { class: "small muted" }, "This updates live as RSVPs come in."), evs.length > 1 ? pick : h("p", {}, h("strong", {}, `${fmtShortDate(evs[0].startsAt)} · ${evs[0].title}`)), body));
  show(evs[0].id);
}

// ---------------- Settings ----------------

function showSettings() {
  const s = {
    siteName: h("input", { value: settings.siteName || DEFAULTS.siteName }),
    partySizeMax: h("input", { type: "number", min: 1, max: 20, value: settings.partySizeMax || DEFAULTS.partySizeMax }),
    replyTo: h("input", { type: "email", value: settings.replyTo || "", placeholder: "Where guest replies go" }),
    seriesMusic: h("input", { value: seriesName("music", settings), maxlength: 60 }),
    seriesSpecial: h("input", { value: seriesName("special", settings), maxlength: 60 }),
  };
  const msg = h("p", { class: "small" });
  const save = h("button", { class: "btn primary" }, "Save settings");
  save.addEventListener("click", async () => {
    const data = {
      siteName: s.siteName.value.trim() || DEFAULTS.siteName,
      partySizeMax: Math.max(1, Math.min(20, parseInt(s.partySizeMax.value, 10) || DEFAULTS.partySizeMax)),
      replyTo: s.replyTo.value.trim(),
      seriesNames: {
        music: s.seriesMusic.value.trim() || DEFAULTS.seriesNames.music,
        special: s.seriesSpecial.value.trim() || DEFAULTS.seriesNames.special,
      },
    };
    try { await setDoc(doc(db, "settings", "site"), data, { merge: true }); settings = { ...settings, ...data }; msg.className = "small ok-note"; msg.textContent = "Saved."; }
    catch (e) { msg.className = "small error"; msg.textContent = e.message; }
  });
  // "Coming up" lines for the public pages, one future program per line. v1.39: one list per series page.
  const cuText = h("textarea", { rows: 5, placeholder: "February: Romantic Love Songs\nMarch: Simon and Garfunkel" });
  cuText.value = (Array.isArray(settings.comingUp) ? settings.comingUp : []).join("\n");
  const cuSpecial = h("textarea", { rows: 4, placeholder: "March: Bruce Lee" });
  cuSpecial.value = (Array.isArray(settings.comingUpSpecial) ? settings.comingUpSpecial : []).join("\n");
  const cuMsg = h("p", { class: "small" });
  const cuSave = h("button", { class: "btn primary", type: "button" }, "Save Coming up lists");
  const toLines = (ta) => ta.value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 24);
  cuSave.addEventListener("click", async () => {
    const data = { comingUp: toLines(cuText), comingUpSpecial: toLines(cuSpecial) };
    try { await setDoc(doc(db, "settings", "site"), data, { merge: true }); settings = { ...settings, ...data }; cuMsg.className = "small ok-note"; cuMsg.textContent = "Saved. It's on the public pages now."; }
    catch (e) { cuMsg.className = "small error"; cuMsg.textContent = e.message; }
  });
  let siteBase = settings.siteUrl || DEFAULTS.siteUrl;
  if (USE_EMULATOR) siteBase = new URL("../", location.href).href;
  const specialUrl = siteBase + "?series=special";
  const comingUpPanel = h("div", { class: "panel" }, h("h2", {}, "Coming up (public pages)"),
    h("p", { class: "small muted" }, "One future program per line, shown under the current program. A line becomes a link once you publish a program whose title is in the line (for example a program titled \"Simon and Garfunkel\"). Delete a line when its show is over."),
    h("h3", {}, seriesName("music", settings)), h("p", { class: "small muted" }, "Main page: ", h("a", { href: siteBase, target: "_blank" }, siteBase)),
    cuText,
    h("h3", {}, seriesName("special", settings)), h("p", { class: "small muted" }, "Its own page: ", h("a", { href: specialUrl, target: "_blank" }, specialUrl)),
    cuSpecial,
    h("div", { class: "btn-row" }, cuSave), cuMsg);
  const vList = h("ul", { class: "rsvp-list" });
  const vUid = h("input", { placeholder: "Their code (UID)" });
  const vName = h("input", { placeholder: "Name, e.g. Concierge desk" });
  const vMsg = h("p", { class: "small" });
  const vAdd = h("button", { class: "btn", type: "button" }, "Add view-only user");
  async function loadViewers() {
    const vs = await getDocs(collection(db, "viewers"));
    clear(vList);
    if (vs.empty) vList.append(h("li", { class: "muted small" }, "No one yet."));
    vs.docs.forEach((d) => {
      const rm = h("button", { class: "btn small danger", type: "button" }, "Remove");
      rm.addEventListener("click", async () => { if (confirm(`Remove view-only access for ${d.data().name || d.id}?`)) { await deleteDoc(d.ref); loadViewers(); } });
      vList.append(h("li", { class: "rsvp-row" }, h("div", { class: "who" }, h("div", { class: "name" }, d.data().name || "(no name)"), h("div", { class: "meta" }, d.id)), h("div", { class: "row-actions" }, rm)));
    });
  }
  vAdd.addEventListener("click", async () => {
    const uid = vUid.value.trim();
    if (!/^[A-Za-z0-9]{10,128}$/.test(uid)) { vMsg.className = "small error"; vMsg.textContent = "Paste the code shown on their \"Not authorized\" screen."; return; }
    try { await setDoc(doc(db, "viewers", uid), { name: vName.value.trim() || "View-only", addedAt: serverTimestamp() }); vUid.value = ""; vName.value = ""; vMsg.className = "small ok-note"; vMsg.textContent = "Added. Ask them to reload the admin page."; loadViewers(); }
    catch (e) { vMsg.className = "small error"; vMsg.textContent = e.message; }
  });
  loadViewers();
  const viewers = h("div", { class: "panel" }, h("h2", {}, "View-only access"),
    h("p", { class: "small muted" }, "Lets someone (like the concierge) see the headcount and names for upcoming programs, nothing else. Have them open the admin page and sign in with Google. They'll see a code; paste it here."),
    h("div", { class: "grid2" }, vUid, vName), h("div", { class: "btn-row" }, vAdd), vMsg, vList);

  clear(root).append(h("div", { class: "panel" }, h("h2", {}, "Settings"),
    h("div", { class: "form" },
      lbl("Site name (page heading and email sender name)", s.siteName),
      lbl("Largest party size on the RSVP form", s.partySizeMax),
      lbl("Reply-To email", s.replyTo, "Guests who reply to a confirmation reach this address."),
      h("div", { class: "grid2" },
        lbl("Series name: music programs", s.seriesMusic, "Label on music events."),
        lbl("Series name: special programs", s.seriesSpecial, "Label on non-music events (talks). Also the heading of their emails.")),
      msg, save)), comingUpPanel, viewers);
}

// Live preview of Markdown text under a textarea (hidden when empty).
function mdPreview(ta) {
  const box = h("div", { class: "md md-preview" });
  const wrap = h("div", {}, h("div", { class: "small muted" }, "Preview"), box);
  const draw = () => { clear(box).append(renderMd(ta.value)); wrap.hidden = !ta.value.trim(); };
  ta.addEventListener("input", draw);
  draw();
  return wrap;
}
