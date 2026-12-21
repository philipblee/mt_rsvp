import {
  collection, query, where, getDocs, getDoc, doc, addDoc, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js";
import { db, functions } from "./firebase.js";
import { DEFAULTS, VERSION, seriesKey, seriesName } from "./config.js";
import { h, clear, fmtPhone } from "./dom.js";
import { renderMd } from "./md.js";
import { fmtDate, timeWithLocal, toDate, viewerTz } from "./time.js";
import { calendarInfo, googleUrl, outlookUrl, downloadIcs } from "./calendar.js";

const app = document.getElementById("app");
const verEl = document.getElementById("version");
if (verEl) verEl.textContent = VERSION;
let settings = { ...DEFAULTS };

init().catch((err) => {
  console.error(err);
  clear(app).append(h("p", { class: "error center" }, "Sorry, the programs couldn't load. Please refresh the page."));
});

const params = new URLSearchParams(location.search);
let autoOpen = null; // { eventId, mode } from an invite link
// The building manager's email link (?from=building): upcoming programs only, and RSVPs are tagged so you can count them.
const fromBuilding = params.get("from") === "building";
// v1.39: each series has its own page. The main link is the music program; ?series=special is MT Special Programs.
// An invite link for a special program (?e=<id>) opens the special page by itself.
let pageSeries = params.get("series") === "special" ? "special" : "music";
const seriesQuery = () => (pageSeries === "special" ? "series=special" : "");
const pageHref = () => {
  const q = [seriesQuery(), params.has("emulator") ? "emulator=1" : ""].filter(Boolean).join("&");
  return location.pathname + (q ? "?" + q : "");
};

// The Special Programs page gets its own heading (the series name, editable in Admin > Settings).
function specialHeader() {
  const name = seriesName("special", settings);
  document.getElementById("site-name").textContent = name;
  document.title = name;
  const eyebrow = document.querySelector(".site-header .eyebrow");
  if (eyebrow) eyebrow.textContent = "Talks and special evenings";
}

async function init() {
  try {
    const s = await getDoc(doc(db, "settings", "site"));
    if (s.exists()) settings = { ...settings, ...s.data() };
  } catch { /* use defaults */ }
  document.getElementById("site-name").textContent = settings.siteName;
  document.title = settings.siteName;

  if (params.get("manage") && params.get("t")) return showManage(params.get("manage"), params.get("t"));

  const snap = await getDocs(query(collection(db, "events"), where("status", "==", "published")));
  const allEvents = snap.docs.map((d) => normalize(d.id, d.data()));
  const linked = params.get("e") && allEvents.find((e) => e.id === params.get("e"));
  if (linked) pageSeries = seriesKey(linked);
  const events = allEvents.filter((e) => seriesKey(e) === pageSeries);
  if (pageSeries === "special") specialHeader();
  const now = Date.now();
  const upcoming = events.filter((e) => !isPast(e, now)).sort((a, b) => a.startsAt - b.startsAt);
  const past = events.filter((e) => isPast(e, now)).sort((a, b) => b.startsAt - a.startsAt);

  // Personal invite link: ?g=<token>[&e=<eventId>&mode=in-person|zoom|decline]
  // getGuest also records that they opened it, for the program in the link (or the next program shown).
  if (params.get("g")) {
    try {
      const openedFor = params.get("e") || (upcoming[0] && upcoming[0].id) || "";
      const res = await httpsCallable(functions, "getGuest")({ token: params.get("g"), eventId: openedFor });
      saveGuest({ ...res.data, token: params.get("g") });
    } catch (e) { console.warn("invite link not recognized", e); }
  }
  if (params.get("e")) autoOpen = { eventId: params.get("e"), mode: ["zoom", "decline"].includes(params.get("mode")) ? params.get("mode") : "in-person" };
  // Keep personal tokens out of the address bar so a copied URL is safe to share.
  if (params.has("g") || params.has("e")) history.replaceState(null, "", pageHref());

  clear(app);
  const guest = loadGuest();
  if (guest) {
    const notYou = h("button", { class: "link-btn", type: "button" }, `Not ${guest.firstName}?`);
    notYou.addEventListener("click", () => { forgetGuest(); location.reload(); });
    app.append(h("div", { class: "welcome-banner" },
      h("strong", {}, guest.email ? `Welcome back, ${guest.firstName}!` : `Hi ${guest.firstName}!`), " ",
      upcoming.some((e) => e.rsvpsOpen) ? (guest.email ? "Tap RSVP below. Your details are already filled in. " : "Tap RSVP below to let me know you're coming. ") : "",
      notYou));
  }
  // Only the next program gets a full card. Later ones go in the "Coming up" list.
  const [next, ...later] = upcoming;
  if (next) {
    const card = eventCard(next, false);
    card.classList.add("featured");
    app.append(card);
  } else {
    app.append(h("p", { class: "muted center" }, "The next program will be announced here soon."));
  }
  const coming = comingUpList(next, later);
  if (coming) app.append(coming);
  // Past programs stay folded away behind a button so the page is just the current program.
  if (past.length && !fromBuilding) {
    const pastBox = h("div", { class: "past-programs", hidden: true });
    const toggle = h("button", { class: "btn past-toggle", type: "button", "aria-expanded": "false" }, `Show past programs (${past.length})`);
    let built = false;
    toggle.addEventListener("click", () => {
      if (!built) {
        pastBox.append(h("h2", { class: "section-divider" }, h("span", {}, "Past programs")));
        past.forEach((e) => pastBox.append(eventCard(e, true)));
        built = true;
      }
      const open = pastBox.hidden;
      pastBox.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.textContent = open ? "Hide past programs" : `Show past programs (${past.length})`;
    });
    app.append(h("div", { class: "past-toggle-row" }, toggle), pastBox);
  }
  if (autoOpen) {
    const card = document.getElementById(`e-${autoOpen.eventId}`);
    const btn = card && card.querySelector(autoOpen.mode === "decline" ? ".rsvp .decline-open" : ".rsvp > button");
    if (btn) {
      btn.click();
      const radio = card.querySelector(`input[name=mode][value="${autoOpen.mode}"]`);
      if (radio) radio.checked = true;
      // Wait for the flyer to load first: if it loads after the scroll, the page jumps and a tap on Send can miss.
      const img = card.querySelector("img.cover");
      const go = () => card.querySelector(".rsvp").scrollIntoView({ behavior: "auto", block: "start" });
      if (img && !img.complete) {
        let done = false; const once = () => { if (!done) { done = true; go(); } };
        img.addEventListener("load", once); img.addEventListener("error", once); setTimeout(once, 2500);
      } else go();
    }
  }
}

// "Coming up": Philip's lines from Admin > Settings (e.g. "February: Romantic Love Songs").
// A line turns into a link once a published program's title appears in it; tapping it opens that program's card.
// Published later programs with no matching line are listed too, so none go missing.
function comingUpList(next, later) {
  const key = (t) => String(t || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "");
  const src = pageSeries === "special" ? settings.comingUpSpecial : settings.comingUp;
  const lines = (Array.isArray(src) ? src : []).map((x) => String(x).trim()).filter(Boolean);
  const used = new Set();
  const items = [];
  for (const line of lines) {
    const k = key(line);
    if (next && key(next.title).length >= 3 && k.includes(key(next.title))) continue; // already shown above
    const ev = later.find((e) => !used.has(e.id) && key(e.title).length >= 3 && k.includes(key(e.title)));
    if (ev) used.add(ev.id);
    items.push({ text: line, ev });
  }
  later.filter((e) => !used.has(e.id)).forEach((e) => items.push({
    text: `${e.startsAt.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "long", day: "numeric" })}: ${e.title}`, ev: e }));
  if (!items.length) return null;
  const list = h("ul", { class: "coming-up-list" });
  for (const { text, ev } of items) {
    if (!ev) { list.append(h("li", {}, h("span", { class: "coming-up-text" }, text))); continue; }
    const btn = h("button", { class: "coming-up-link", type: "button", "aria-expanded": "false" }, text, h("span", { class: "chev", "aria-hidden": "true" }, "›"));
    const slot = h("div", { class: "coming-up-card", hidden: true });
    const li = h("li", {}, btn, slot);
    const open = (show) => {
      if (show && !slot.firstChild) slot.append(eventCard(ev, false));
      slot.hidden = !show;
      btn.setAttribute("aria-expanded", String(show));
      li.classList.toggle("open", show);
    };
    btn.addEventListener("click", () => open(slot.hidden));
    if (autoOpen && autoOpen.eventId === ev.id) open(true); // invite link for a later program
    list.append(li);
  }
  return h("section", { class: "coming-up" }, h("h2", { class: "section-divider" }, h("span", {}, "Coming up")), list);
}

function normalize(id, d) {
  const startsAt = toDate(d.startsAt);
  const zoomStartsAt = toDate(d.zoomStartsAt) || new Date(startsAt.getTime() + DEFAULTS.zoomOffsetMin * 60000);
  return { id, ...d, startsAt, zoomStartsAt, endsAt: toDate(d.endsAt) };
}

function isPast(e, now) {
  if (e.happened) return true;
  const end = e.endsAt || new Date(e.zoomStartsAt.getTime() + 90 * 60000);
  return end.getTime() < now;
}

function images(e) {
  const imgs = [...(e.images || [])].sort((a, b) => (b.isCover - a.isCover) || ((a.sortOrder || 0) - (b.sortOrder || 0)));
  if (!imgs.length && e.imageUrl) imgs.push({ url: e.imageUrl, caption: null, isCover: true });
  return imgs;
}

function attendanceBadge(e) {
  if (e.finalAttendance == null || e.finalAttendance === "") return null;
  const txt = e.finalAttendanceHigh ? `${e.finalAttendance}–${e.finalAttendanceHigh} attended` : `${e.finalAttendance} attended`;
  return h("span", { class: "badge" }, txt);
}

function eventCard(e, past) {
  const imgs = images(e);
  const cover = imgs[0];
  const card = h("article", { class: "event-card" + (past ? " past" : " upcoming"), id: `e-${e.id}` });

  if (cover && !past) card.append(h("img", { class: "cover", src: cover.url, alt: e.title, loading: "eager" }));

  const head = h("div", { class: "event-body" },
    h("p", { class: "event-series series-" + seriesKey(e) }, seriesName(seriesKey(e), settings)),
    h("p", { class: "event-date" }, fmtDate(e.startsAt)),
    h("h3", { class: "event-title" }, e.title),
    e.theme ? h("p", { class: "event-theme" }, e.theme) : null,
  );
  card.append(head);

  if (!past) {
    head.append(h("ul", { class: "times" },
      h("li", {}, h("strong", {}, "Doors & appetizers: "), timeWithLocal(e.startsAt)),
      h("li", {}, h("strong", {}, e.zoomEnabled ? "Program & Zoom: " : "Program starts: "), timeWithLocal(e.zoomStartsAt)),
      h("li", {}, h("strong", {}, "Where: "), e.location || DEFAULTS.location, e.zoomEnabled ? " · or on Zoom" : ""),
    ));
  } else {
    const b = attendanceBadge(e);
    if (b) head.append(b);
  }

  if (past && e.recap) head.append(h("div", { class: "recap md" }, renderMd(e.recap)));
  if (!past) { const pv = previewPlayer(e); if (pv) head.append(pv); }
  if (e.description) head.append(collapsible(e.description, past));

  if (past && imgs.length) head.append(gallery(imgs, e.title));

  if (!past) {
    if (e.rsvpsOpen) head.append(rsvpSection(e));
    else head.append(h("p", { class: "muted" }, "RSVPs are not open yet."));
  }
  return card;
}

// v1.37: short preview clip uploaded by the host. Never autoplays; the guest taps play.
function previewPlayer(e) {
  const p = e.preview;
  // https only (http allowed just for the local emulator).
  if (!p || !p.url || !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost):)/.test(p.url)) return null;
  const cover = images(e)[0];
  const player = p.kind === "audio"
    ? h("audio", { src: p.url, controls: true, preload: "metadata" })
    : h("video", { src: p.url, controls: true, preload: "metadata", playsinline: true, ...(cover ? { poster: cover.url } : {}) });
  return h("div", { class: "preview-clip" }, h("p", { class: "preview-label" }, p.kind === "audio" ? "🎧 Listen to a short preview" : "▶ Watch a short preview"), player);
}

function collapsible(text, startCollapsed) {
  const p = h("div", { class: "description md" + (startCollapsed ? " clamped" : "") }, renderMd(text));
  if (!startCollapsed || text.length < 280) { p.classList.remove("clamped"); return p; }
  const btn = h("button", { class: "link-btn", type: "button" }, "Read more");
  btn.addEventListener("click", () => {
    p.classList.toggle("clamped");
    btn.textContent = p.classList.contains("clamped") ? "Read more" : "Show less";
  });
  return h("div", {}, p, btn);
}

function gallery(imgs, title) {
  const g = h("div", { class: "gallery" });
  imgs.forEach((im) => {
    const t = h("button", { class: "thumb", type: "button", "aria-label": im.caption || title },
      h("img", { src: im.url, alt: im.caption || title, loading: "lazy" }));
    t.addEventListener("click", () => openLightbox(im, title));
    g.append(t);
  });
  return g;
}

function openLightbox(im, title) {
  const lb = document.getElementById("lightbox");
  lb.querySelector("img").src = im.url;
  lb.querySelector("img").alt = im.caption || title;
  lb.querySelector(".lightbox-caption").textContent = im.caption || "";
  lb.hidden = false;
  const close = () => { lb.hidden = true; };
  lb.onclick = (ev) => { if (ev.target === lb || ev.target.classList.contains("lightbox-close")) close(); };
  document.onkeydown = (ev) => { if (ev.key === "Escape") close(); };
}

// ---------- RSVP ----------

function rsvpSection(e) {
  const wrap = h("section", { class: "rsvp" });
  const open = h("button", { class: "btn primary big", type: "button" }, "RSVP: count me in");
  // v1.38: "Can't make it" with a reason (feedback for Philip). Doesn't count in the headcount.
  const no = h("button", { class: "link-btn decline-open", type: "button" }, "Can't make it");
  const noRow = h("p", { class: "center decline-row" }, no);
  const reset = () => { clear(wrap).append(open, noRow); };
  open.addEventListener("click", () => { clear(wrap).append(rsvpForm(e, wrap)); });
  no.addEventListener("click", () => { clear(wrap).append(declineForm(e, wrap, reset)); });
  reset();
  return wrap;
}

const DECLINE_REASONS = [
  ["busy", "Would love to come but busy"],
  ["not-interested", "Not interested in this program"],
  ["other", "Other"],
];
function declineForm(e, wrap, back) {
  const err = h("p", { class: "error", role: "alert" });
  const other = h("textarea", { name: "otherText", rows: 2, maxlength: 500, placeholder: "Tell me more (optional)" });
  const otherBox = h("div", { class: "decline-other", hidden: true }, other);
  const reasons = h("fieldset", { class: "mode decline-reasons" }, h("legend", {}, "Sorry you can't make it! Mind telling me why?"),
    DECLINE_REASONS.map(([v, label]) => h("label", { class: "choice" }, h("input", { type: "radio", name: "reason", value: v }), h("span", {}, h("strong", {}, label)))),
    otherBox);
  reasons.addEventListener("change", () => { otherBox.hidden = reasons.querySelector("input[name=reason]:checked")?.value !== "other"; if (!otherBox.hidden) other.focus(); });
  const saved = loadGuest();
  const viaLink = !!(saved && saved.token);
  const form = h("form", { class: "rsvp-form decline-form", novalidate: true },
    reasons,
    h("div", { class: "row2" },
      field("First name", h("input", { name: "firstName", autocomplete: "given-name", required: true, maxlength: 40 })),
      field("Last name", h("input", { name: "lastName", autocomplete: "family-name", maxlength: 40 })),
    ),
    field(viaLink ? "Email (optional)" : "Email", h("input", { name: "email", type: "email", autocomplete: "email", maxlength: 120 })),
    h("label", { class: "check" }, h("input", { type: "checkbox", name: "optIn", checked: true }),
      h("span", {}, "Keep me posted about future programs")),
    h("div", { class: "hp", "aria-hidden": "true" }, h("label", {}, "Website", h("input", { name: "website", tabindex: "-1", autocomplete: "off" }))),
    err,
    h("div", { class: "btn-row" },
      h("button", { class: "btn primary", type: "submit" }, "Send"),
      h("button", { class: "btn back-btn", type: "button" }, "Back")),
  );
  form.querySelector(".back-btn").addEventListener("click", back);
  if (saved) {
    for (const k of ["firstName", "lastName", "email"]) if (saved[k]) form.elements[k].value = saved[k];
    if (saved.email || viaLink) {
      [form.elements.firstName.closest(".row2"), form.elements.email.closest(".field")].forEach((el) => el.classList.add("idf"));
      form.classList.add("known");
      const edit = h("button", { class: "link-btn small", type: "button" }, "Edit details");
      edit.addEventListener("click", () => { form.classList.remove("known"); edit.remove(); });
      form.prepend(h("p", { class: "welcome" }, "Replying as ", h("strong", {}, `${saved.firstName} ${saved.lastName || ""}`.trim()), saved.email ? ` (${saved.email}). ` : ". ", edit));
    }
  }
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    err.textContent = "";
    const f = new FormData(form);
    if (f.get("website")) return;
    const data = {
      eventId: e.id,
      reason: f.get("reason"),
      otherText: String(f.get("otherText") || "").trim(),
      firstName: String(f.get("firstName") || "").trim(),
      lastName: String(f.get("lastName") || "").trim(),
      email: String(f.get("email") || "").trim().toLowerCase(),
      optIn: f.get("optIn") === "on",
    };
    const known = loadGuest();
    if (known && known.token && known.firstName === data.firstName) data.token = String(known.token).slice(0, 64);
    if (!data.reason) return (err.textContent = "Please pick a reason.");
    if (!data.firstName) return (err.textContent = "Please enter your name.");
    if (!data.token && !data.email) return (err.textContent = "Please enter your email address.");
    if (data.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.email)) return (err.textContent = "Please enter a valid email address.");
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Sending…";
    try {
      await httpsCallable(functions, "declineRsvp")(data);
    } catch (e2) {
      console.error(e2);
      btn.disabled = false; btn.textContent = "Send";
      err.textContent = e2.message && !/internal/i.test(e2.message) ? e2.message : "Sorry, that didn't go through. Please try again in a moment.";
      return;
    }
    saveGuest({ ...data, email: data.email || (known && known.email) || "", phone: known && known.phone, token: known && known.token });
    clear(wrap).append(h("div", { class: "confirm" },
      h("h4", {}, `Thanks for letting me know, ${data.firstName}.`),
      h("p", {}, "Hope to see you at a future program!"),
      h("p", { class: "small muted" }, "Change your mind? Reload this page and tap \"RSVP: count me in\". If you had already RSVP'd, use the Change/cancel link in your confirmation email to cancel it.")));
    wrap.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  return form;
}

function rsvpForm(e, wrap) {
  const max = Number(settings.partySizeMax) || DEFAULTS.partySizeMax;
  const sizeOpts = Array.from({ length: max }, (_, i) => h("option", { value: i + 1 }, String(i + 1)));
  const err = h("p", { class: "error", role: "alert" });

  const form = h("form", { class: "rsvp-form", novalidate: true },
    h("div", { class: "row2" },
      field("First name", h("input", { name: "firstName", autocomplete: "given-name", required: true, maxlength: 40 })),
      field("Last name", h("input", { name: "lastName", autocomplete: "family-name", required: true, maxlength: 40 })),
    ),
    // In person only (no Zoom link set on the event): no choice to make, so no question.
    e.zoomEnabled
      ? h("fieldset", { class: "mode" },
        h("legend", {}, "How will you join?"),
        h("label", { class: "choice" }, h("input", { type: "radio", name: "mode", value: "in-person", checked: true }),
          h("span", {}, h("strong", {}, "In person"), h("small", {}, ` doors ${timeWithLocal(e.startsAt)}`))),
        h("label", { class: "choice" }, h("input", { type: "radio", name: "mode", value: "zoom" }),
          h("span", {}, h("strong", {}, "Zoom"), h("small", {}, ` starts ${timeWithLocal(e.zoomStartsAt)}`))))
      : h("input", { type: "hidden", name: "mode", value: "in-person" }),
    h("div", { class: "row2" },
      field("Party size", h("select", { name: "partySize" }, sizeOpts)),
      field("Phone (optional)", h("input", { name: "phone", type: "tel", autocomplete: "tel", maxlength: 30 })),
    ),
    field("Email", h("input", { name: "email", type: "email", autocomplete: "email", required: true, maxlength: 120 }),
      "We'll send your confirmation and reminders here."),
    h("label", { class: "check" }, h("input", { type: "checkbox", name: "optIn", checked: true }),
      h("span", {}, "Keep me posted about future programs")),
    // Honeypot: humans never see or fill this.
    h("div", { class: "hp", "aria-hidden": "true" }, h("label", {}, "Website", h("input", { name: "website", tabindex: "-1", autocomplete: "off" }))),
    err,
    h("p", { class: "small muted center" }, "Tap the button to save your spot. You'll get a confirmation email."),
    h("button", { class: "btn primary big", type: "submit" }, "✓ Yes, I'm coming!"),
  );

  // Returning guest on this device: fill in what they typed last time and fold those fields away.
  const saved = loadGuest();
  if (saved) {
    for (const k of ["firstName", "lastName", "email", "phone"]) if (saved[k]) form.elements[k].value = saved[k];
    if (saved.email) {
    const idFields = [form.elements.firstName.closest(".row2"), form.elements.email.closest(".field"), form.elements.phone.closest(".field")];
    idFields.forEach((el) => el.classList.add("idf"));
    form.classList.add("known");
    }
    const edit = h("button", { class: "link-btn small", type: "button" }, "Edit details");
    edit.addEventListener("click", () => { form.classList.remove("known"); edit.remove(); });
    const notYou = h("button", { class: "link-btn small", type: "button" }, `Not ${saved.firstName}?`);
    notYou.addEventListener("click", () => {
      forgetGuest();
      for (const k of ["firstName", "lastName", "email", "phone"]) form.elements[k].value = "";
      form.classList.remove("known");
      welcome.remove();
      form.elements.firstName.focus();
    });
    const welcome = h("p", { class: "welcome" },
      saved.email ? "Welcome back! Your details are filled in, so just tap \"Yes, I'm coming!\" below. You're RSVPing as " : `Hi ${saved.firstName}! Just add your email, then tap "Yes, I'm coming!" `,
      saved.email ? h("strong", {}, `${saved.firstName} ${saved.lastName || ""}`.trim()) : null, saved.email ? ` (${saved.email}). ` : "",
      saved.email ? edit : null, saved.email ? " · " : "", notYou);
    form.prepend(welcome);
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    err.textContent = "";
    const f = new FormData(form);
    if (f.get("website")) return; // bot
    const data = {
      eventId: e.id,
      firstName: String(f.get("firstName") || "").trim(),
      lastName: String(f.get("lastName") || "").trim(),
      partySize: parseInt(f.get("partySize"), 10),
      mode: f.get("mode") === "zoom" ? "zoom" : "in-person",
      email: String(f.get("email") || "").trim().toLowerCase(),
      phone: fmtPhone(String(f.get("phone") || "").trim()) || null,
      optIn: f.get("optIn") === "on",
      timeZone: viewerTz(),
      source: "web",
      ...(fromBuilding ? { via: "building" } : {}),
      createdBy: "guest",
      attended: false,
      createdAt: serverTimestamp(),
    };
    const known = loadGuest();
    if (known && known.token && known.firstName === data.firstName) data.guestToken = String(known.token).slice(0, 64);
    if (!data.firstName || !data.lastName) return (err.textContent = "Please enter your first and last name.");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.email)) return (err.textContent = "Please enter a valid email address.");
    if (!(data.partySize >= 1 && data.partySize <= max)) return (err.textContent = `Party size must be 1 to ${max}.`);

    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Sending…";
    let ref;
    try {
      ref = await addDoc(collection(db, "rsvps"), data);
    } catch (e2) {
      console.error(e2);
      btn.disabled = false; btn.textContent = "✓ Yes, I'm coming!";
      err.textContent = "Sorry, that didn't go through. Please try again in a moment.";
      return;
    }
    saveGuest({ ...data, token: known && known.token });
    let zoomLink = "";
    if (data.mode === "zoom") {
      try {
        const res = await httpsCallable(functions, "getZoomLink")({ eventId: e.id, rsvpId: ref.id });
        zoomLink = res.data.zoomLink || "";
      } catch (e3) { console.warn("getZoomLink failed", e3); }
    }
    clear(wrap).append(confirmation(e, data, ref.id, zoomLink));
    wrap.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  return form;
}

function field(label, input, hint) {
  return h("label", { class: "field" }, h("span", { class: "label" }, label), input, hint ? h("small", { class: "muted" }, hint) : null);
}

function confirmation(e, d, rsvpId, zoomLink) {
  const zoom = d.mode === "zoom";
  const start = zoom ? e.zoomStartsAt : e.startsAt;
  const cal = calendarInfo(e, d.mode, zoomLink);
  const box = h("div", { class: "confirm" },
    h("h4", {}, `Thanks, ${d.firstName}! You're on the list.`),
    h("p", {}, `${e.title} · ${fmtDate(start)}`),
    h("p", {}, zoom ? `Zoom starts at ${timeWithLocal(start)}.` : `Doors and appetizers at ${timeWithLocal(start)}. Appetizers run about the first 30 minutes, and the program starts at ${timeWithLocal(e.zoomStartsAt)}.`),
    h("p", {}, `Party of ${d.partySize}${zoom ? " on Zoom" : ` · ${e.location || DEFAULTS.location}`}`),
  );

  if (zoom) {
    if (zoomLink) {
      const copy = h("button", { class: "btn", type: "button" }, "Copy link");
      copy.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(zoomLink); copy.textContent = "Copied!"; } catch { copy.textContent = "Copy failed"; }
      });
      box.append(
        h("div", { class: "zoom-box" },
          h("p", { class: "small muted" }, "Your Zoom link"),
          h("p", { class: "zoom-link" }, zoomLink),
          h("div", { class: "btn-row" }, h("a", { class: "btn primary", href: zoomLink, target: "_blank", rel: "noopener" }, "Open Zoom"), copy),
        ),
        h("p", { class: "small" }, "The link is also in your confirmation email, so you can find it later."),
      );
    } else {
      box.append(h("p", {}, "Your Zoom RSVP is in. The confirmation email will include the Zoom link."));
    }
  }

  const ics = h("button", { class: "btn", type: "button" }, "Download .ics");
  ics.addEventListener("click", () => downloadIcs(cal, `${rsvpId}@mt-rsvp`));
  box.append(
    h("p", { class: "small muted" }, "Add to your calendar:"),
    h("div", { class: "btn-row" },
      h("a", { class: "btn", href: googleUrl(cal), target: "_blank", rel: "noopener" }, "Google"),
      h("a", { class: "btn", href: outlookUrl(cal), target: "_blank", rel: "noopener" }, "Outlook"),
      ics),
    h("p", { class: "small muted" }, `A confirmation is on its way to ${d.email}, with a link to change or cancel if your plans change. We'll also send reminders the day before and a few hours before (you can unsubscribe from those). If it doesn't arrive, check your spam folder.`),
  );
  return box;
}

// ---------- Change or cancel (link in the guest's emails) ----------

async function showManage(rsvpId, token) {
  const call = (data) => httpsCallable(functions, "manageRsvp")({ rsvpId, token, ...data });
  const homeLink = h("a", { href: pageHref() }, "See all programs");
  const home = h("p", { class: "center" }, homeLink);
  let info;
  try {
    info = (await call({ action: "get" })).data;
    if (info.event && info.event.series === "special") {
      pageSeries = "special";
      homeLink.href = pageHref();
      specialHeader();
    }
  } catch (e) {
    clear(app).append(h("article", { class: "event-card" }, h("div", { class: "event-body" },
      h("h3", { class: "event-title" }, "Change your RSVP"), h("p", {}, e.message || "This link isn't valid."))), home);
    return;
  }
  const ev = { ...info.event, startsAt: new Date(info.event.startsAt), zoomStartsAt: new Date(info.event.zoomStartsAt) };
  const body = h("div", { class: "event-body" },
    h("p", { class: "event-date" }, fmtDate(ev.startsAt)),
    h("h3", { class: "event-title" }, ev.title),
    ev.theme ? h("p", { class: "event-theme" }, ev.theme) : null,
    h("p", {}, `Hi ${info.firstName}, you're on the list for a party of ${info.partySize}, ${info.mode === "zoom" ? "on Zoom" : "in person"}.`));
  clear(app).append(h("article", { class: "event-card upcoming" }, body), home);
  if (info.closed) { body.append(h("p", { class: "muted" }, "This program has already started. To change anything, just reply to your confirmation email.")); return; }

  const max = Number(info.partySizeMax) || DEFAULTS.partySizeMax;
  const err = h("p", { class: "error", role: "alert" });
  const form = h("form", { class: "rsvp-form", novalidate: true },
    ev.zoomEnabled ? h("fieldset", { class: "mode" }, h("legend", {}, "How will you join?"),
      h("label", { class: "choice" }, h("input", { type: "radio", name: "mode", value: "in-person", checked: info.mode !== "zoom" }),
        h("span", {}, h("strong", {}, "In person"), h("small", {}, ` doors ${timeWithLocal(ev.startsAt)}`))),
      h("label", { class: "choice" }, h("input", { type: "radio", name: "mode", value: "zoom", checked: info.mode === "zoom" }),
        h("span", {}, h("strong", {}, "Zoom"), h("small", {}, ` starts ${timeWithLocal(ev.zoomStartsAt)}`))))
      : h("input", { type: "hidden", name: "mode", value: info.mode === "zoom" ? "zoom" : "in-person" }),
    field("Party size", h("select", { name: "partySize" },
      Array.from({ length: Math.max(max, info.partySize) }, (_, i) => h("option", { value: i + 1, selected: i + 1 === info.partySize }, String(i + 1))))),
    err,
    h("button", { class: "btn primary big", type: "submit" }, "Save changes"));
  const cancelBtn = h("button", { class: "btn", type: "button" }, "Cancel my RSVP");
  const cancelArea = h("div", { class: "btn-row" }, cancelBtn);
  body.append(form, h("p", { class: "small muted" }, "Can't make it after all?"), cancelArea);

  const done = (msg) => { form.remove(); cancelArea.remove(); body.querySelectorAll(".small.muted").forEach((x) => x.remove()); body.append(h("div", { class: "confirm" }, h("h4", {}, msg))); };

  form.addEventListener("submit", async (evt) => {
    evt.preventDefault(); err.textContent = "";
    const f = new FormData(form);
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; btn.textContent = "Saving…";
    try {
      const res = await call({ action: "update", mode: f.get("mode"), partySize: parseInt(f.get("partySize"), 10) });
      done(res.data.changed ? "Saved. We've emailed you the updated details." : "No changes needed. You're all set.");
    } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = "Save changes"; }
  });
  cancelBtn.addEventListener("click", () => {
    const yes = h("button", { class: "btn danger", type: "button" }, "Yes, cancel it");
    const no = h("button", { class: "btn", type: "button" }, "Keep my RSVP");
    clear(cancelArea).append(yes, no);
    no.addEventListener("click", () => clear(cancelArea).append(cancelBtn));
    yes.addEventListener("click", async () => {
      yes.disabled = true; yes.textContent = "Cancelling…";
      try { await call({ action: "cancel" }); done("Your RSVP is cancelled. Hope to see you at a future program!"); }
      catch (e) { err.textContent = e.message; clear(cancelArea).append(cancelBtn); }
    });
  });
}

// Remember a guest's details on their own device only (never sent anywhere else).
const GUEST_KEY = "mt_rsvp_guest";
function loadGuest() {
  try { const g = JSON.parse(localStorage.getItem(GUEST_KEY) || "null"); return g && g.firstName ? g : null; } catch { return null; }
}
function saveGuest(d) {
  try { localStorage.setItem(GUEST_KEY, JSON.stringify({ firstName: d.firstName, lastName: d.lastName, email: d.email || "", phone: d.phone || "", token: d.token || "" })); } catch { /* private mode */ }
}
function forgetGuest() { try { localStorage.removeItem(GUEST_KEY); } catch { /* ignore */ } }
