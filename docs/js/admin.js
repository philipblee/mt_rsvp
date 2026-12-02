import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut, connectAuthEmulator,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, query, where,
  onSnapshot, serverTimestamp, Timestamp, writeBatch,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  getStorage, ref as sref, uploadBytes, getDownloadURL, connectStorageEmulator,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js";
import { app, db, functions, USE_EMULATOR } from "./firebase.js";
import { DEFAULTS } from "./config.js";
import { h, clear } from "./dom.js";
import { etInputToDate, dateToEtInput, toDate, fmtShortDate } from "./time.js";

const auth = getAuth(app);
const storage = getStorage(app);
if (USE_EMULATOR) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectStorageEmulator(storage, "127.0.0.1", 9199);
  window.__testAuth = auth; // lets local tests sign in without a popup
}
const root = document.getElementById("admin-app");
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
  if (!isAdmin) return showNotAuthorized(u);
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
    h("p", { class: "small" }, "To add it: Firebase console → Firestore → collection ", h("code", {}, "admins"),
      " → Add document with this ID, and one field name (string)."),
    h("p", {}, h("code", {}, u.uid), " ", copy),
  ));
}

function go(tab) {
  stopRsvpListener();
  nav.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  if (tab === "events") return showEventList();
  if (tab === "mailing") return showMailingList();
  if (tab === "settings") return showSettings();
}

function stopRsvpListener() { if (unsubRsvps) { unsubRsvps(); unsubRsvps = null; } }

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

  const list = h("ul", { class: "event-list" });
  events.forEach((e) => {
    const li = h("li", {},
      h("span", { class: "when" }, e.startsAt ? fmtShortDate(e.startsAt) : "—"),
      h("span", { class: "ttl" }, e.title || "(untitled)"),
      h("span", { class: "pill " + (e.status === "published" ? "pub" : "draft") }, e.status === "published" ? "Published" : "Draft"),
      e.rsvpsOpen ? h("span", { class: "pill" }, "RSVPs open") : null,
    );
    li.addEventListener("click", () => showEvent(e.id));
    list.append(li);
  });
  clear(root).append(h("div", { class: "panel" },
    h("div", { class: "btn-row" }, newBtn, pastBtn),
    events.length ? list : h("p", { class: "muted" }, "No events yet. Create one, or import from Meetup."),
  ));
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
  importBtn.addEventListener("click", async () => {
    importMsg.textContent = "Importing…"; importMsg.className = "small muted";
    try {
      const res = await httpsCallable(functions, "importMeetupEvent")({ url: meetupUrl.value.trim() });
      const d = res.data;
      const dup = eventsCache.find((x) => x.meetupEventId === d.meetupEventId && x.id !== eventId);
      f.title.value = d.title || f.title.value;
      f.description.value = d.description || f.description.value;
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
      meetupState = { meetupUrl: d.meetupUrl, meetupEventId: d.meetupEventId };
      importMsg.className = dup ? "small error" : "small ok-note";
      importMsg.textContent = dup
        ? `Imported, but "${dup.title}" already uses this Meetup event. Saving will create a second copy.`
        : "Imported. Check the location, trim Meetup-only text (Venmo, 'RSVP on Meetup'), then save.";
    } catch (e) {
      importMsg.className = "small error";
      importMsg.textContent = `Import failed: ${e.message}. You can paste the details by hand instead.`;
    }
  });
  let meetupState = { meetupUrl: ev.meetupUrl || null, meetupEventId: ev.meetupEventId || null };

  // ---- Fields
  const f = {
    title: h("input", { value: ev.title || "", required: true, maxlength: 140 }),
    theme: h("input", { value: ev.theme || "", maxlength: 140, placeholder: "e.g. Elvis tribute" }),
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
  const uploadMsg = h("p", { class: "small muted" });
  function renderImages() {
    clear(imgWrap);
    images.forEach((im, i) => {
      const cover = h("label", { class: "check small" }, h("input", { type: "radio", name: "cover", checked: !!im.isCover }), "Cover");
      cover.querySelector("input").addEventListener("change", () => { images.forEach((x, j) => (x.isCover = j === i)); });
      const cap = h("input", { value: im.caption || "", placeholder: "Caption" });
      cap.addEventListener("input", () => (im.caption = cap.value || null));
      const del = h("button", { class: "btn small danger", type: "button" }, "Remove");
      del.addEventListener("click", () => {
        images.splice(i, 1);
        if (images.length && !images.some((x) => x.isCover)) images[0].isCover = true;
        renderImages();
      });
      imgWrap.append(h("div", { class: "img-item" }, h("img", { src: im.url, alt: "" }), cover, cap, del));
    });
  }
  renderImages();
  fileInput.addEventListener("change", async () => {
    const files = [...fileInput.files];
    for (const [n, file] of files.entries()) {
      uploadMsg.textContent = `Uploading ${n + 1} of ${files.length}…`;
      try {
        const blob = await shrink(file, 1600);
        const path = `event-images/${eventId}/${Date.now()}-${file.name.replace(/[^\w.-]/g, "_")}`;
        const r = sref(storage, path);
        await uploadBytes(r, blob, { contentType: blob.type || file.type });
        const url = await getDownloadURL(r);
        images.push({ url, caption: null, isCover: images.length === 0, sortOrder: images.length });
      } catch (e) { uploadMsg.textContent = `Upload failed: ${e.message}`; return; }
    }
    uploadMsg.textContent = "Uploaded. Remember to save.";
    fileInput.value = "";
    renderImages();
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
      startsAt: Timestamp.fromDate(startsAt),
      zoomStartsAt: Timestamp.fromDate(zoomStartsAt),
      endsAt: endsAt ? Timestamp.fromDate(endsAt) : null,
      location: f.location.value.trim() || DEFAULTS.location,
      description: f.description.value.replace(/\r\n/g, "\n").trim(),
      recap: f.recap.value.trim(),
      images,
      imageUrl: cover ? cover.url : null,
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
      lbl("Title", f.title),
      lbl("Theme", f.theme),
      h("div", { class: "grid3" },
        lbl("Doors & appetizers (ET)", f.startsAt),
        lbl("Program / Zoom starts (ET)", f.zoomStartsAt, "Defaults to doors + 30 min"),
        lbl("Ends (ET, optional)", f.endsAt),
      ),
      lbl("Location", f.location),
      lbl("Description (plain text)", f.description),
      lbl("Zoom link (private, never shown publicly)", f.zoomLink, "Leave blank to hide the Zoom option."),
      h("h3", {}, "Images"),
      h("p", { class: "small muted" }, "Only use photos you took and are comfortable making public."),
      imgWrap, fileInput, uploadMsg,
      h("h3", {}, "Status"),
      h("label", { class: "check" }, f.published, h("span", {}, "Published (visible on the site)")),
      h("label", { class: "check" }, f.rsvpsOpen, h("span", {}, "RSVPs open")),
      h("label", { class: "check" }, f.happened, h("span", {}, "This already happened (past event, no RSVP form)")),
      h("h3", {}, "After the program"),
      h("div", { class: "grid2" }, lbl("Final attendance", f.finalAttendance, "Shown as a badge on the past event"), lbl("Up to (range)", f.finalAttendanceHigh)),
      lbl("Recap", f.recap),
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

function rsvpPanel(eventId, ev) {
  const panel = h("div", { class: "panel" }, h("h2", {}, "RSVPs & attendance"));
  const counts = h("div", { class: "counts" });
  const filters = h("div", { class: "filters" });
  const search = h("input", { placeholder: "Search name", type: "search" });
  const list = h("ul", { class: "rsvp-list" });
  const bulk = h("button", { class: "btn small", type: "button" }, "Mark all shown as attended");
  let rows = [];
  let filter = "all";

  const FILTERS = [["all", "All"], ["unmarked", "Not marked"], ["attended", "Attended"], ["in-person", "In person"],
    ["zoom", "Zoom"], ["web", "Web"], ["building", "Building"], ["walk-in", "Walk-in"]];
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
      if (filter === "unmarked") return !r.attended;
      if (filter === "attended") return r.attended;
      if (["in-person", "zoom"].includes(filter)) return r.mode === filter;
      if (["web", "building", "walk-in"].includes(filter)) return r.source === filter;
      return true;
    });
  }

  function render() {
    const sum = (arr) => arr.reduce((n, r) => n + (Number(r.partySize) || 1), 0);
    const ip = rows.filter((r) => r.mode !== "zoom");
    const zm = rows.filter((r) => r.mode === "zoom");
    const ipRsvp = sum(ip.filter((r) => r.source !== "walk-in"));
    const ipAtt = sum(ip.filter((r) => r.attended));
    const zmRsvp = sum(zm); const zmAtt = sum(zm.filter((r) => r.attended));
    const fill = ipRsvp ? Math.round((ipAtt / ipRsvp) * 100) + "%" : "—";
    clear(counts).append(
      cnt(`${ipRsvp} / ${ipAtt}`, "In person RSVP / came"),
      cnt(`${zmRsvp} / ${zmAtt}`, "Zoom RSVP / joined"),
      cnt(ev.finalAttendance != null ? (ev.finalAttendanceHigh ? `${ev.finalAttendance}–${ev.finalAttendanceHigh}` : ev.finalAttendance) : ipAtt, ev.finalAttendance != null ? "Official room count" : "In the room (marked)"),
      cnt(fill, "Came ÷ RSVP'd (in person)"),
    );
    clear(list);
    const vis = visible().sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
    if (!vis.length) list.append(h("li", { class: "muted small" }, rows.length ? "No matches." : "No RSVPs yet."));
    vis.forEach((r) => {
      const tog = h("button", { class: "toggle" + (r.attended ? " on" : ""), type: "button" }, r.attended ? "✓ Came" : "Came?");
      tog.addEventListener("click", () => updateDoc(doc(db, "rsvps", r.id), { attended: !r.attended }));
      const actions = h("div", { class: "row-actions" });
      if (r.email) {
        const resend = h("button", { class: "btn small", type: "button", title: "Resend confirmation email" }, "✉");
        resend.addEventListener("click", async () => {
          resend.disabled = true;
          try { await httpsCallable(functions, "resendConfirmation")({ rsvpId: r.id }); resend.textContent = "Sent"; } catch (e) { alertLike(e.message); resend.disabled = false; }
        });
        actions.append(resend);
      }
      const del = h("button", { class: "btn small danger", type: "button", title: "Delete" }, "×");
      del.addEventListener("click", () => { if (confirm(`Remove ${r.firstName} ${r.lastName}?`)) deleteDoc(doc(db, "rsvps", r.id)); });
      actions.append(del);
      const meta = [r.mode === "zoom" ? "Zoom" : "In person", r.source, r.email, r.phone].filter(Boolean).join(" · ");
      list.append(h("li", { class: "rsvp-row" },
        tog,
        h("div", { class: "who" }, h("div", { class: "name" }, `${r.firstName} ${r.lastName}`, r.partySize > 1 ? ` (+${r.partySize - 1})` : ""), h("div", { class: "meta" }, meta)),
        actions));
    });
  }

  bulk.addEventListener("click", async () => {
    const vis = visible().filter((r) => !r.attended);
    if (!vis.length || !confirm(`Mark ${vis.length} as attended?`)) return;
    const b = writeBatch(db);
    vis.forEach((r) => b.update(doc(db, "rsvps", r.id), { attended: true }));
    await b.commit();
  });

  // Add person (building RSVPs and walk-ins)
  const a = {
    firstName: h("input", { placeholder: "First", autocomplete: "off" }),
    lastName: h("input", { placeholder: "Last", autocomplete: "off" }),
    partySize: h("input", { type: "number", min: 1, max: 20, value: 1, style: { maxWidth: "80px" } }),
    source: h("select", {}, h("option", { value: "building" }, "Building"), h("option", { value: "walk-in" }, "Walk-in")),
    mode: h("select", {}, h("option", { value: "in-person" }, "In person"), h("option", { value: "zoom" }, "Zoom")),
    email: h("input", { type: "email", placeholder: "Email (optional)" }),
  };
  const addBtn = h("button", { class: "btn primary", type: "submit" }, "Add");
  const addForm = h("form", { class: "add-person" },
    h("div", { class: "inline" }, a.firstName, a.lastName, a.partySize),
    h("div", { class: "inline", style: { marginTop: "8px" } }, a.source, a.mode, a.email, addBtn));
  addForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!a.firstName.value.trim()) return a.firstName.focus();
    const email = a.email.value.trim().toLowerCase();
    await addDoc(collection(db, "rsvps"), {
      eventId, firstName: a.firstName.value.trim(), lastName: a.lastName.value.trim(),
      partySize: Math.max(1, parseInt(a.partySize.value, 10) || 1),
      mode: a.mode.value, source: a.source.value, email: email || null, phone: null, optIn: false,
      attended: a.source.value === "walk-in", createdAt: serverTimestamp(), createdBy: user.uid,
    });
    a.firstName.value = ""; a.lastName.value = ""; a.partySize.value = 1; a.email.value = "";
    a.firstName.focus();
  });

  panel.append(counts, h("div", { class: "inline" }, h("div", { class: "field" }, search), bulk), filters, list, addForm);
  unsubRsvps = onSnapshot(query(collection(db, "rsvps"), where("eventId", "==", eventId)), (snap) => {
    rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  });
  return panel;
}

function cnt(big, small) { return h("div", { class: "count" }, h("b", {}, String(big)), h("span", {}, small)); }
function alertLike(msg) { root.prepend(h("p", { class: "error panel" }, msg)); }

// ---------------- Mailing list ----------------

async function showMailingList() {
  clear(root).append(h("p", { class: "muted" }, "Loading…"));
  const [rs, us, evs] = await Promise.all([
    getDocs(collection(db, "rsvps")), getDocs(collection(db, "unsubscribes")), loadEvents(),
  ]);
  const unsub = new Set(us.docs.map((d) => d.data().email));
  const titles = Object.fromEntries(evs.map((e) => [e.id, e.title]));
  const people = new Map();
  rs.docs.forEach((d) => {
    const r = d.data();
    if (!r.email || !r.optIn || unsub.has(r.email)) return;
    const p = people.get(r.email) || { email: r.email, firstName: r.firstName, lastName: r.lastName, phone: r.phone || "", events: new Set() };
    p.events.add(titles[r.eventId] || r.eventId);
    if (r.phone) p.phone = r.phone;
    people.set(r.email, p);
  });
  const all = [...people.values()].sort((x, y) => x.lastName.localeCompare(y.lastName));
  const dl = h("button", { class: "btn primary" }, "Download CSV");
  dl.addEventListener("click", () => {
    const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
    const csv = ["First,Last,Email,Phone,Programs", ...all.map((p) => [p.firstName, p.lastName, p.email, p.phone, [...p.events].join("; ")].map(q).join(","))].join("\r\n");
    const a = h("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: "mailing-list.csv" });
    document.body.append(a); a.click(); a.remove();
  });
  const tbl = h("table", { class: "mail" }, h("tr", {}, h("th", {}, "Name"), h("th", {}, "Email"), h("th", {}, "Programs")),
    all.map((p) => h("tr", {}, h("td", {}, `${p.firstName} ${p.lastName}`), h("td", {}, p.email), h("td", { class: "small muted" }, [...p.events].join(", ")))));
  clear(root).append(h("div", { class: "panel" },
    h("h2", {}, `Mailing list (${all.length})`),
    h("p", { class: "small muted" }, "Everyone who RSVP'd online and ticked \"Keep me posted\", minus anyone who unsubscribed."),
    h("div", { class: "btn-row" }, dl), tbl));
}

// ---------------- Settings ----------------

function showSettings() {
  const s = {
    siteName: h("input", { value: settings.siteName || DEFAULTS.siteName }),
    partySizeMax: h("input", { type: "number", min: 1, max: 20, value: settings.partySizeMax || DEFAULTS.partySizeMax }),
    replyTo: h("input", { type: "email", value: settings.replyTo || "", placeholder: "Where guest replies go" }),
  };
  const msg = h("p", { class: "small" });
  const save = h("button", { class: "btn primary" }, "Save settings");
  save.addEventListener("click", async () => {
    const data = {
      siteName: s.siteName.value.trim() || DEFAULTS.siteName,
      partySizeMax: Math.max(1, Math.min(20, parseInt(s.partySizeMax.value, 10) || DEFAULTS.partySizeMax)),
      replyTo: s.replyTo.value.trim(),
    };
    try { await setDoc(doc(db, "settings", "site"), data, { merge: true }); settings = { ...settings, ...data }; msg.className = "small ok-note"; msg.textContent = "Saved."; }
    catch (e) { msg.className = "small error"; msg.textContent = e.message; }
  });
  clear(root).append(h("div", { class: "panel" }, h("h2", {}, "Settings"),
    h("div", { class: "form" },
      lbl("Site name (page heading and email sender name)", s.siteName),
      lbl("Largest party size on the RSVP form", s.partySizeMax),
      lbl("Reply-To email", s.replyTo, "Guests who reply to a confirmation reach this address."),
      msg, save)));
}
