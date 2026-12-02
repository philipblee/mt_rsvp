const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const { setGlobalOptions } = require("firebase-functions/v2");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const crypto = require("crypto");

const { buildMessage, send, unsubUrl, unsubToken, emailKey, escHtml } = require("./lib/mail");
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

// Sends one email for an RSVP. kind: ack | reminder24 | reminder3
async function sendRsvpMail(kind, rsvpId, rsvp, ev, settings) {
  if (!rsvp.email) return false;
  let zoomLink = "";
  if (rsvp.mode === "zoom") {
    const sec = await db.doc(`eventSecrets/${rsvp.eventId}`).get();
    zoomLink = (sec.exists && sec.data().zoomLink) || "";
  }
  const secret = UNSUB_SECRET.value();
  const unsubscribeUrl = unsubUrl(rsvp.email, secret);
  const msg = buildMessage({ kind, ev, rsvp, rsvpId, zoomLink, settings, unsubscribeUrl });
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
