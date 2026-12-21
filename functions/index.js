const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated, onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const { setGlobalOptions } = require("firebase-functions/v2");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const crypto = require("crypto");

const {
  buildMessage, buildInvite, send, unsubUrl, unsubToken, emailKey, escHtml, rsvpToken, manageUrl, inviteUrl, siteUrl,
} = require("./lib/mail");
const { importMeetup } = require("./lib/meetup");
const { eventTimes } = require("./lib/calendar");

admin.initializeApp();
const db = admin.firestore();
setGlobalOptions({ region: "us-central1", maxInstances: 5 });

// Set with: firebase functions:secrets:set GMAIL_USER   (and the other two)
const GMAIL_USER = defineSecret("GMAIL_USER");
const GMAIL_APP_PASSWORD = defineSecret("GMAIL_APP_PASSWORD");
const UNSUB_SECRET = defineSecret("UNSUB_SECRET");
const MAIL_SECRETS = [GMAIL_USER, GMAIL_APP_PASSWORD, UNSUB_SECRET];

const ZOOM_LINK_TTL_MS = 15 * 60 * 1000;
const H = 3600 * 1000;
const newToken = () => crypto.randomBytes(16).toString("base64url");
function sameToken(a, b) {
  return typeof a === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

async function isAdmin(uid) {
  if (!uid) return false;
  return (await db.doc(`admins/${uid}`).get()).exists;
}

async function getSettings() {
  const s = await db.doc("settings/site").get();
  return s.exists ? s.data() : {};
}

async function isUnsubscribed(email) {
  if (!email) return true;
  return (await db.doc(`unsubscribes/${emailKey(email)}`).get()).exists;
}

// Sends one email for an RSVP. kind: ack | updated | reminder24 | reminder3
async function sendRsvpMail(kind, rsvpId, rsvp, ev, settings) {
  if (!rsvp.email) return false;
  let zoomLink = "";
  if (rsvp.mode === "zoom") {
    const sec = await db.doc(`eventSecrets/${rsvp.eventId}`).get();
    zoomLink = (sec.exists && sec.data().zoomLink) || "";
  }
  const secret = UNSUB_SECRET.value();
  const unsubscribeUrl = unsubUrl(rsvp.email, secret);
  const manageLink = manageUrl(rsvpId, secret, settings);
  const msg = buildMessage({ kind, ev, rsvp, rsvpId, zoomLink, settings, unsubscribeUrl, manageLink });
  await send({
    to: rsvp.email, msg, settings, unsubscribeUrl,
    gmailUser: GMAIL_USER.value(), gmailPass: GMAIL_APP_PASSWORD.value(),
  });
  return true;
}

// ---------- Zoom link (only after a Zoom RSVP) ----------
exports.getZoomLink = onCall(async (req) => {
  const { eventId, rsvpId } = req.data || {};
  if (typeof eventId !== "string" || typeof rsvpId !== "string" || !eventId || !rsvpId || eventId.length > 64 || rsvpId.length > 64) {
    throw new HttpsError("invalid-argument", "Bad request");
  }
  const r = await db.doc(`rsvps/${rsvpId}`).get();
  if (!r.exists || r.data().eventId !== eventId || r.data().mode !== "zoom") throw new HttpsError("permission-denied", "No Zoom RSVP found");
  const created = r.data().createdAt && r.data().createdAt.toDate();
  if (!created || Date.now() - created.getTime() > ZOOM_LINK_TTL_MS) {
    throw new HttpsError("failed-precondition", "Please use the link in your confirmation email.");
  }
  const sec = await db.doc(`eventSecrets/${eventId}`).get();
  const zoomLink = sec.exists ? sec.data().zoomLink : "";
  if (!zoomLink) throw new HttpsError("not-found", "No Zoom link for this event");
  return { zoomLink };
});

// ---------- Confirmation email on each web RSVP ----------
exports.sendRsvpAcknowledgement = onDocumentCreated({ document: "rsvps/{rsvpId}", secrets: MAIL_SECRETS }, async (event) => {
  const snap = event.data;
  if (!snap) return;
  const rsvp = snap.data();
  if (rsvp.source !== "web" || !rsvp.email || rsvp.ackSentAt) return;

  // A new RSVP with "keep me posted" re-subscribes someone who opted out earlier.
  if (rsvp.optIn) await db.doc(`unsubscribes/${emailKey(rsvp.email)}`).delete().catch(() => {});

  const evSnap = await db.doc(`events/${rsvp.eventId}`).get();
  if (!evSnap.exists) return;
  try {
    await sendRsvpMail("ack", snap.id, rsvp, evSnap.data(), await getSettings());
    await snap.ref.update({ ackSentAt: FieldValue.serverTimestamp() });
  } catch (e) {
    logger.error("ack send failed", { rsvpId: snap.id, err: e.message });
    await snap.ref.update({ ackError: String(e.message).slice(0, 300) });
  }
});

// ---------- Admin: resend confirmation ----------
exports.resendConfirmation = onCall({ secrets: MAIL_SECRETS }, async (req) => {
  if (!(await isAdmin(req.auth && req.auth.uid))) throw new HttpsError("permission-denied", "Admins only");
  const rsvpId = req.data && req.data.rsvpId;
  if (typeof rsvpId !== "string" || !rsvpId) throw new HttpsError("invalid-argument", "rsvpId required");
  const snap = await db.doc(`rsvps/${rsvpId}`).get();
  if (!snap.exists || !snap.data().email) throw new HttpsError("not-found", "No email on that RSVP");
  const evSnap = await db.doc(`events/${snap.data().eventId}`).get();
  if (!evSnap.exists) throw new HttpsError("not-found", "Event not found");
  try {
    await sendRsvpMail("ack", snap.id, snap.data(), evSnap.data(), await getSettings());
  } catch (e) {
    throw new HttpsError("internal", `Email failed: ${e.message}`);
  }
  await snap.ref.update({ ackSentAt: FieldValue.serverTimestamp() });
  return { ok: true };
});

// ---------- Reminders: ~24h and ~3h before each guest's start ----------
exports.sendEventReminders = onSchedule({ schedule: "every 15 minutes", timeZone: "America/New_York", secrets: MAIL_SECRETS }, async () => {
  const now = Date.now();
  const evs = await db.collection("events").where("status", "==", "published").get();
  const settings = await getSettings();
  for (const evDoc of evs.docs) {
    const ev = evDoc.data();
    if (ev.happened || !ev.startsAt) continue;
    const t = eventTimes(ev);
    const latest = Math.max(t.doors.getTime(), t.zoom.getTime());
    if (latest < now || t.doors.getTime() - now > 25 * H) continue;

    const rs = await db.collection("rsvps").where("eventId", "==", evDoc.id).get();
    for (const r of rs.docs) {
      const rsvp = r.data();
      if (!rsvp.email || rsvp.source !== "web") continue;
      const start = (rsvp.mode === "zoom" ? t.zoom : t.doors).getTime();
      const until = start - now;
      if (until <= 0) continue;
      const created = rsvp.createdAt ? rsvp.createdAt.toDate().getTime() : 0;
      let kind = null;
      const update = {};
      if (until <= 3 * H && !rsvp.reminder3hSentAt) {
        kind = "reminder3";
        update.reminder3hSentAt = FieldValue.serverTimestamp();
        if (!rsvp.reminder24hSentAt) update.reminder24hSentAt = "skipped";
        if (now - created < 60 * 60 * 1000) kind = null; // just RSVP'd, the confirmation is enough
      } else if (until <= 24 * H && until > 3 * H && !rsvp.reminder24hSentAt) {
        kind = "reminder24";
        update.reminder24hSentAt = FieldValue.serverTimestamp();
        if (now - created < 2 * H) kind = null;
      } else {
        continue;
      }
      if (kind && !(await isUnsubscribed(rsvp.email))) {
        try { await sendRsvpMail(kind, r.id, rsvp, ev, settings); } catch (e) {
          logger.error("reminder failed", { rsvpId: r.id, kind, err: e.message });
          continue; // try again next run
        }
      }
      if (!kind) for (const k of Object.keys(update)) update[k] = "skipped";
      await r.ref.update(update);
    }
  }
});

// ---------- Unsubscribe (link in every email) ----------
exports.unsubscribe = onRequest({ secrets: [UNSUB_SECRET] }, async (req, res) => {
  const email = String(req.query.e || (req.body && req.body.e) || "").trim().toLowerCase();
  const token = String(req.query.t || (req.body && req.body.t) || "");
  const expected = email ? unsubToken(email, UNSUB_SECRET.value()) : "";
  const valid = email && token.length === expected.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  const page = (body) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe</title>
<body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:480px;margin:40px auto;padding:16px;line-height:1.5">${body}</body>`;
  if (!valid) { res.status(400).send(page("<h2>Link not valid</h2><p>This unsubscribe link is incomplete. Just reply to any email and we'll take you off the list.</p>")); return; }

  if (req.method === "POST") {
    await db.doc(`unsubscribes/${emailKey(email)}`).set({ email, unsubscribedAt: FieldValue.serverTimestamp() });
    res.send(page(`<h2>You're unsubscribed</h2><p>${escHtml(email)} won't get any more reminders or announcements. If you RSVP again later, you'll get a confirmation for that program.</p>`));
    return;
  }
  // GET shows a button, so email link scanners don't unsubscribe people by accident.
  res.send(page(`<h2>Unsubscribe?</h2><p>Stop reminders and announcements to <strong>${escHtml(email)}</strong>.</p>
<form method="post"><input type="hidden" name="e" value="${escHtml(email)}"><input type="hidden" name="t" value="${escHtml(token)}">
<button style="font-size:16px;padding:10px 18px;border-radius:8px;border:0;background:#8c2f39;color:#fff">Unsubscribe</button></form>`));
});

// ---------- Admin: import a Meetup event ----------
exports.importMeetupEvent = onCall({ timeoutSeconds: 30 }, async (req) => {
  if (!(await isAdmin(req.auth && req.auth.uid))) throw new HttpsError("permission-denied", "Admins only");
  try {
    return await importMeetup(req.data && req.data.url, admin.storage().bucket());
  } catch (e) {
    throw new HttpsError("failed-precondition", e.message);
  }
});

// ---------- Personal invite link: ?g=<token> fills in the guest's details ----------
async function personByToken(token) {
  let q = await db.collection("people").where("token", "==", token).limit(1).get();
  // After two People records are merged, the removed record's link still works.
  if (q.empty) q = await db.collection("people").where("oldTokens", "array-contains", token).limit(1).get();
  return q.empty ? null : q.docs[0];
}
const validToken = (t) => typeof t === "string" && t.length >= 16 && t.length <= 64;

// v1.38: also records that the person opened their link (and for which program), for "opened but didn't RSVP".
exports.getGuest = onCall(async (req) => {
  const token = req.data && req.data.token;
  if (!validToken(token)) throw new HttpsError("invalid-argument", "Bad link");
  const d = await personByToken(token);
  if (!d) throw new HttpsError("not-found", "This invite link isn't valid any more.");
  const p = d.data();
  try {
    const now = FieldValue.serverTimestamp();
    const upd = { linkOpenedAt: now, linkOpens: FieldValue.increment(1) };
    if (!p.linkFirstOpenedAt) upd.linkFirstOpenedAt = now;
    const eventId = req.data.eventId;
    if (typeof eventId === "string" && eventId && eventId.length <= 64 && !eventId.includes("/")) {
      const ev = await db.doc(`events/${eventId}`).get();
      if (ev.exists && ev.data().status === "published" && !(p.opened && p.opened[eventId])) upd.opened = { [eventId]: now };
    }
    await d.ref.set(upd, { merge: true });
  } catch (e) { logger.warn("link open not recorded", { err: e.message }); }
  return { firstName: p.firstName || "", lastName: p.lastName || "", email: p.email, phone: p.phone ? fmtPhone(p.phone) : "" };
});

// ---------- v1.38: "Can't make it" (decline with a reason) ----------
// One decline per person per program (declines/{eventId}__{personId}); a later RSVP removes it.
const DECLINE_REASONS = ["busy", "not-interested", "other"];
exports.declineRsvp = onCall(async (req) => {
  const d = req.data || {};
  const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const eventId = str(d.eventId, 64);
  const firstName = str(d.firstName, 40), lastName = str(d.lastName, 40);
  const email = str(d.email, 120).toLowerCase();
  const reason = d.reason;
  const otherText = str(d.otherText, 500);
  if (!eventId || eventId.includes("/") || !DECLINE_REASONS.includes(reason)) throw new HttpsError("invalid-argument", "Please pick a reason.");
  if (!firstName) throw new HttpsError("invalid-argument", "Please enter your name.");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpsError("invalid-argument", "Please enter a valid email address.");
  const evSnap = await db.doc(`events/${eventId}`).get();
  const ev = evSnap.exists ? evSnap.data() : null;
  if (!ev || ev.status !== "published" || !ev.rsvpsOpen || ev.happened) throw new HttpsError("failed-precondition", "This program isn't taking replies any more.");

  // Who is it? Their personal link first, then their email.
  const tokenDoc = validToken(d.token) ? await personByToken(d.token) : null;
  if (!tokenDoc && !email) throw new HttpsError("invalid-argument", "Please enter your email address.");
  let ref = tokenDoc ? tokenDoc.ref : db.doc(`people/${emailKey(email)}`);
  const cur = tokenDoc || (await ref.get());
  const optIn = typeof d.optIn === "boolean" ? d.optIn : null;
  const upd = { updatedAt: FieldValue.serverTimestamp() };
  if (!cur.exists) {
    Object.assign(upd, { email, firstName, lastName, optIn: !!optIn, token: newToken(), addedBy: "decline", createdAt: FieldValue.serverTimestamp() });
  } else if (optIn !== null && cur.data().email) upd.optIn = optIn;
  await ref.set(upd, { merge: true });
  if (optIn && (email || (cur.exists && cur.data().email))) await db.doc(`unsubscribes/${emailKey(email || cur.data().email)}`).delete().catch(() => {});

  await db.doc(`declines/${eventId}__${ref.id}`).set({
    eventId, personId: ref.id, firstName, lastName,
    email: email || (cur.exists && cur.data().email) || null,
    guestToken: tokenDoc ? d.token : null,
    reason, otherText: reason === "other" ? otherText : "",
    createdAt: FieldValue.serverTimestamp(),
  });
  logger.info("decline", { eventId, reason });
  return { ok: true };
});

// A yes RSVP replaces that person's "Can't make it" for the same program.
exports.clearDeclineOnRsvp = onDocumentCreated("rsvps/{rsvpId}", async (event) => {
  const r = event.data && event.data.data();
  if (!r || !r.eventId || r.source === "walk-in") return;
  const ds = await db.collection("declines").where("eventId", "==", r.eventId).get();
  if (ds.empty) return;
  const ids = new Set([r.personId, r.email ? emailKey(r.email) : null].filter(Boolean));
  const email = (r.email || "").toLowerCase();
  for (const d of ds.docs) {
    const x = d.data();
    if (ids.has(x.personId) || (email && x.email === email) || (r.guestToken && x.guestToken === r.guestToken)) {
      await d.ref.delete();
      logger.info("decline replaced by RSVP", { eventId: r.eventId, personId: x.personId });
    }
  }
});

// ---------- Guest changes or cancels their own RSVP (link in every email) ----------
exports.manageRsvp = onCall({ secrets: MAIL_SECRETS }, async (req) => {
  const { rsvpId, token, action } = req.data || {};
  if (typeof rsvpId !== "string" || !rsvpId || rsvpId.length > 64 || !["get", "update", "cancel"].includes(action)) {
    throw new HttpsError("invalid-argument", "Bad request");
  }
  if (!sameToken(token, rsvpToken(rsvpId, UNSUB_SECRET.value()))) throw new HttpsError("permission-denied", "This link isn't valid.");
  const ref = db.doc(`rsvps/${rsvpId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "This RSVP has been cancelled.");
  const r = snap.data();
  const evSnap = await db.doc(`events/${r.eventId}`).get();
  if (!evSnap.exists) throw new HttpsError("not-found", "This program is no longer listed.");
  const ev = evSnap.data();
  const settings = await getSettings();
  const max = Number(settings.partySizeMax) || 4;
  const t = eventTimes(ev);
  const closed = !!ev.happened || Date.now() > t.zoom.getTime();

  if (action === "get") {
    return {
      firstName: r.firstName, mode: r.mode, partySize: r.partySize, partySizeMax: max, closed,
      event: {
        id: r.eventId, title: ev.title || "", theme: ev.theme || "", location: ev.location || "",
        startsAt: t.doors.getTime(), zoomStartsAt: t.zoom.getTime(), zoomEnabled: !!ev.zoomEnabled,
        series: ev.series === "special" ? "special" : "music",
      },
    };
  }
  if (closed) throw new HttpsError("failed-precondition", "This program has already started, so the RSVP can't be changed here. Just reply to your confirmation email.");

  if (action === "cancel") {
    await ref.delete();
    logger.info("guest cancelled RSVP", { rsvpId, eventId: r.eventId });
    return { ok: true };
  }

  const mode = req.data.mode === "zoom" ? "zoom" : "in-person";
  const partySize = Number(req.data.partySize);
  if (!Number.isInteger(partySize) || partySize < 1 || partySize > max) throw new HttpsError("invalid-argument", `Party size must be 1 to ${max}.`);
  if (mode === "zoom" && !ev.zoomEnabled) throw new HttpsError("failed-precondition", "Zoom isn't offered for this program.");
  if (mode === r.mode && partySize === r.partySize) return { ok: true, changed: false };
  await ref.update({ mode, partySize, updatedAt: FieldValue.serverTimestamp(), updatedBy: "guest" });
  try {
    await sendRsvpMail("updated", rsvpId, { ...r, mode, partySize }, ev, settings);
  } catch (e) {
    logger.error("update email failed", { rsvpId, err: e.message });
  }
  return { ok: true, changed: true };
});

// ---------- Admin: email invitations with personal RSVP buttons ----------
async function ensureToken(ref, person) {
  if (person.token) return person.token;
  const token = newToken();
  await ref.set({ token }, { merge: true });
  return token;
}

exports.sendInvites = onCall({ secrets: MAIL_SECRETS, timeoutSeconds: 540 }, async (req) => {
  if (!(await isAdmin(req.auth && req.auth.uid))) throw new HttpsError("permission-denied", "Admins only");
  const { eventId, mode } = req.data || {}; // mode: "preview" | "test" | "send"
  if (typeof eventId !== "string" || !eventId || eventId.length > 64) throw new HttpsError("invalid-argument", "eventId required");
  const evSnap = await db.doc(`events/${eventId}`).get();
  if (!evSnap.exists) throw new HttpsError("not-found", "Event not found");
  const ev = evSnap.data();
  if (mode !== "test" && (ev.status !== "published" || !ev.rsvpsOpen || ev.happened)) {
    throw new HttpsError("failed-precondition", "Publish the event and open RSVPs before sending invites.");
  }
  const settings = await getSettings();
  const secret = UNSUB_SECRET.value();
  const mail = (to, person, token) => {
    const links = {
      inPerson: inviteUrl(settings, { token, eventId, mode: "in-person" }),
      zoom: ev.zoomEnabled ? inviteUrl(settings, { token, eventId, mode: "zoom" }) : null,
      decline: token ? inviteUrl(settings, { token, eventId, mode: "decline" }) : null,
      // v1.39: a special program's invite points to the Special Programs page.
      page: siteUrl(settings) + (ev.series === "special" ? "?series=special" : ""),
    };
    const unsubscribeUrl = unsubUrl(to, secret);
    const msg = buildInvite({ ev, person, settings, links, unsubscribeUrl });
    return send({ to, msg, settings, unsubscribeUrl, gmailUser: GMAIL_USER.value(), gmailPass: GMAIL_APP_PASSWORD.value() });
  };

  if (mode === "test") {
    const to = req.auth.token && req.auth.token.email;
    if (!to) throw new HttpsError("failed-precondition", "Your account has no email address.");
    const ref = db.doc(`people/${emailKey(to)}`);
    const ps = await ref.get();
    const person = ps.exists ? ps.data() : { firstName: "" };
    const token = ps.exists ? await ensureToken(ref, person) : null;
    try { await mail(to, person, token); } catch (e) { throw new HttpsError("internal", `Email failed: ${e.message}`); }
    return { sent: 1, to };
  }

  const [people, unsubs, rsvps, declines] = await Promise.all([
    db.collection("people").get(),
    db.collection("unsubscribes").get(),
    db.collection("rsvps").where("eventId", "==", eventId).get(),
    db.collection("declines").where("eventId", "==", eventId).get(),
  ]);
  // Said "Can't make it" to this program: don't invite them again.
  const declinedIds = new Set(declines.docs.map((d) => d.data().personId));
  const declinedEmails = new Set(declines.docs.map((d) => d.data().email).filter(Boolean));
  const unsub = new Set(unsubs.docs.map((d) => d.data().email));
  const going = new Set(rsvps.docs.map((d) => (d.data().email || "").toLowerCase()).filter(Boolean));
  const goingIds = new Set(rsvps.docs.map((d) => d.data().personId).filter(Boolean));
  const byId = new Map(people.docs.map((d) => [d.id, d.data()]));
  const textedFor = (q) => !!(q && q.texted && q.texted[eventId]);
  let alreadyInvited = 0, alreadyRsvpd = 0, alreadyTexted = 0, remoteSkipped = 0, declined = 0;
  const todo = [];
  for (const d of people.docs) {
    const p = d.data();
    const main = p.withId ? byId.get(p.withId) : null; // plus-one: their main person's RSVP/text covers them
    if (!p.email || !p.optIn || unsub.has(p.email)) continue;
    if (p.remoteOnly && !ev.zoomEnabled) { remoteSkipped++; continue; } // Zoom-only people, in-person-only program
    if (going.has(p.email) || goingIds.has(d.id) || (p.withId && goingIds.has(p.withId))) { alreadyRsvpd++; continue; }
    if (declinedIds.has(d.id) || declinedEmails.has(p.email) || (p.withId && declinedIds.has(p.withId))) { declined++; continue; }
    if (textedFor(p) || textedFor(main)) { alreadyTexted++; continue; }
    if ((p.invitedEvents || []).includes(eventId)) { alreadyInvited++; continue; }
    todo.push(d);
  }
  if (mode !== "send") return { count: todo.length, alreadyInvited, alreadyRsvpd, alreadyTexted, remoteSkipped, declined };

  const LIMIT = 400; // Gmail allows ~500 a day
  let sent = 0; const failed = [];
  for (const d of todo.slice(0, LIMIT)) {
    const p = d.data();
    try {
      const token = await ensureToken(d.ref, p);
      await mail(p.email, p, token);
      await d.ref.set({ invitedEvents: FieldValue.arrayUnion(eventId) }, { merge: true });
      sent++;
    } catch (e) {
      logger.error("invite failed", { person: d.id, err: e.message });
      failed.push(p.email);
    }
  }
  return { sent, failed, remaining: Math.max(0, todo.length - LIMIT) };
});

// US phone numbers as 555-123-4567 (same as docs/js/dom.js). Anything else is left as typed.
function fmtPhone(x) {
  const s = String(x).trim(), d = s.replace(/\D/g, "");
  const ten = d.length === 11 && d[0] === "1" ? d.slice(1) : d;
  if (s.startsWith("+") && !s.startsWith("+1")) return s;
  return ten.length === 10 ? `${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}` : s;
}

// ---------- People list: one record per email, kept in sync with RSVPs ----------
exports.syncPerson = onDocumentWritten("rsvps/{rsvpId}", async (event) => {
  const before = event.data.before.exists ? event.data.before.data() : null;
  const after = event.data.after.exists ? event.data.after.data() : null;
  const r = after || before;
  if (!r || !r.email) return;
  let ref = db.doc(`people/${emailKey(r.email)}`);
  const update = { email: r.email.trim().toLowerCase(), updatedAt: FieldValue.serverTimestamp() };
  // RSVP linked to a person who has a different email (two records merged in admin): keep it on that person.
  if (typeof r.personId === "string" && r.personId && r.personId !== ref.id) {
    const pr = await db.doc(`people/${r.personId}`).get();
    if (pr.exists && pr.data().email) { ref = pr.ref; delete update.email; }
  }
  // Someone you added by phone only RSVP'd from their personal link: move that record to their email.
  if (!before && after && typeof r.guestToken === "string" && r.guestToken) {
    const q = await db.collection("people").where("token", "==", r.guestToken).limit(1).get();
    const d = q.empty ? null : q.docs[0];
    if (d && d.id !== ref.id && !d.data().email) {
      const old = d.data();
      const cur = await ref.get();
      const merged = { ...old, ...(cur.exists ? cur.data() : {}) };
      merged.notes = [old.notes, cur.exists && cur.data().notes].filter(Boolean).join(" · ") || null;
      if (!merged.token) merged.token = old.token;
      await ref.set(merged, { merge: true });
      await d.ref.delete();
    }
  }
  if (!after) {
    // RSVP deleted: drop it from this person's history.
    update.rsvpEvents = FieldValue.arrayRemove(r.eventId);
    update.attendedEvents = FieldValue.arrayRemove(r.eventId);
    if ((await ref.get()).exists) await ref.set(update, { merge: true }); // don't recreate someone you removed
    return;
  }
  if (!before) {
    // New RSVP: latest name/phone wins; web RSVPs record the opt-in choice.
    if (r.firstName) update.firstName = r.firstName;
    if (r.lastName) update.lastName = r.lastName;
    if (r.phone) update.phone = fmtPhone(r.phone);
    if (r.source === "web" && typeof r.optIn === "boolean") update.optIn = r.optIn;
    update.rsvpEvents = FieldValue.arrayUnion(r.eventId);
    update.lastRsvpAt = FieldValue.serverTimestamp();
  }
  update.attendedEvents = after.attended ? FieldValue.arrayUnion(r.eventId) : FieldValue.arrayRemove(r.eventId);
  const snap = await ref.get();
  if (!snap.exists) { update.createdAt = FieldValue.serverTimestamp(); update.addedBy = "rsvp"; if (update.optIn === undefined) update.optIn = false; }
  if (!snap.exists || !snap.data().token) update.token = newToken();
  await ref.set(update, { merge: true });
});

// Nightly backup of all Firestore collections to gs://mt-rsvp-a5e2b-backups (kept 30 days).
// Run it now: gcloud scheduler jobs run firebase-schedule-backupFirestore-us-central1 --location us-central1
const { exportFirestore } = require("./lib/backup");
exports.backupFirestore = onSchedule({ schedule: "every day 03:00", timeZone: "America/New_York", retryCount: 1 }, async () => {
  const projectId = process.env.GCLOUD_PROJECT || JSON.parse(process.env.FIREBASE_CONFIG || "{}").projectId;
  const client = new admin.firestore.v1.FirestoreAdminClient();
  const { operation, outputUriPrefix } = await exportFirestore(client, projectId);
  logger.info("Firestore backup started", { outputUriPrefix, operation });
});
