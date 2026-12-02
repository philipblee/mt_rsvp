// Builds and sends confirmation and reminder emails through Gmail (app password).
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const { calendarInfo, googleUrl, outlookUrl, icsText, eventTimes, DEFAULT_LOCATION } = require("./calendar");

const ET = "America/New_York";

function fmtDate(d, tz = ET) {
  return d.toLocaleDateString("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric" });
}
function fmtTime(d, tz = ET) {
  return d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
}
function tzName(d, tz) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(d);
  return (p.find((x) => x.type === "timeZoneName") || {}).value || tz;
}
function sameWall(d, a, b) {
  const f = (tz) => d.toLocaleString("en-US", { timeZone: tz });
  return f(a) === f(b);
}

// "6:30 PM ET (4:30 PM MST your time)"
function timeWithLocal(d, guestTz) {
  let tz = guestTz;
  try { if (tz) new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { tz = null; }
  const et = `${fmtTime(d)} ET`;
  if (!tz || sameWall(d, tz, ET)) return et;
  const day = fmtDate(d, tz) !== fmtDate(d) ? `, ${d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" })}` : "";
  return `${et} (${fmtTime(d, tz)} ${tzName(d, tz)}${day} your time)`;
}

function escHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function emailKey(email) { return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 40); }

function unsubToken(email, secret) {
  return crypto.createHmac("sha256", secret).update(email.trim().toLowerCase()).digest("base64url").slice(0, 32);
}

function unsubUrl(email, secret) {
  const project = process.env.GCLOUD_PROJECT || JSON.parse(process.env.FIREBASE_CONFIG || "{}").projectId;
  return `https://us-central1-${project}.cloudfunctions.net/unsubscribe?e=${encodeURIComponent(email)}&t=${unsubToken(email, secret)}`;
}

/**
 * kind: "ack" | "reminder24" | "reminder3"
 */
function buildMessage({ kind, ev, rsvp, rsvpId, zoomLink, settings, unsubscribeUrl }) {
  const zoom = rsvp.mode === "zoom";
  const t = eventTimes(ev);
  const start = zoom ? t.zoom : t.doors;
  const cal = calendarInfo(ev, rsvp.mode, zoomLink);
  const site = settings.siteName || "Philip Lee's Music Program";
  const location = ev.location || DEFAULT_LOCATION;
  const when = `${fmtDate(start)} at ${timeWithLocal(start, rsvp.timeZone)}`;

  const subject = {
    ack: `You're on the list: ${ev.title}`,
    reminder24: `Tomorrow: ${ev.title}`,
    reminder3: `Starting soon: ${ev.title}`,
  }[kind];
  const intro = {
    ack: `Thanks for your RSVP, ${rsvp.firstName}! You're on the list.`,
    reminder24: `Hi ${rsvp.firstName}, a reminder that ${ev.title} is tomorrow.`,
    reminder3: `Hi ${rsvp.firstName}, ${ev.title} starts in a few hours.`,
  }[kind];

  const lines = [];
  lines.push(["Program", ev.title + (ev.theme ? ` (${ev.theme})` : "")]);
  if (zoom) {
    lines.push(["Zoom starts", when]);
  } else {
    lines.push(["Doors & appetizers", when]);
    lines.push(["Program starts", timeWithLocal(t.zoom, rsvp.timeZone)]);
    lines.push(["Where", location]);
  }
  lines.push(["Party size", String(rsvp.partySize)]);

  const zoomHtml = zoom && zoomLink
    ? `<p style="margin:16px 0;padding:12px;border:1px solid #ddd;border-radius:8px">
         <strong>Your Zoom link</strong><br><a href="${escHtml(zoomLink)}">${escHtml(zoomLink)}</a></p>`
    : zoom ? `<p>The Zoom link will be sent before the program.</p>` : "";
  const note = zoom
    ? "Please join a minute or two early."
    : "Appetizers are served for about the first 30 minutes, then the program begins.";

  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.5;color:#1f1b16;max-width:560px;margin:0 auto;padding:16px">
<h2 style="font-family:Georgia,serif;color:#8c2f39;margin:0 0 12px">${escHtml(site)}</h2>
<p>${escHtml(intro)}</p>
<table style="border-collapse:collapse;margin:8px 0">${lines.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#6b6259;vertical-align:top">${escHtml(k)}</td><td style="padding:4px 0"><strong>${escHtml(v)}</strong></td></tr>`).join("")}</table>
<p>${escHtml(note)}</p>
${zoomHtml}
<p>Add to calendar: <a href="${escHtml(googleUrl(cal))}">Google</a> · <a href="${escHtml(outlookUrl(cal))}">Outlook</a> · or open the attached .ics file.</p>
<p style="color:#6b6259;font-size:13px;margin-top:24px;border-top:1px solid #eee;padding-top:12px">
You're receiving this because you RSVP'd for ${escHtml(ev.title)} at Millennium Tower, 1 Franklin Street.
Need to change your RSVP? Just reply to this email.<br>
${unsubscribeUrl ? `<a href="${escHtml(unsubscribeUrl)}" style="color:#6b6259">Unsubscribe from reminders and announcements</a>` : ""}
</p></body></html>`;

  const text = [
    site, "", intro, "",
    ...lines.map(([k, v]) => `${k}: ${v}`), "", note,
    zoom && zoomLink ? `\nYour Zoom link: ${zoomLink}\n` : "",
    `Add to Google Calendar: ${googleUrl(cal)}`,
    `Add to Outlook: ${outlookUrl(cal)}`, "",
    `You're receiving this because you RSVP'd for ${ev.title}. Reply to this email to change your RSVP.`,
    unsubscribeUrl ? `Unsubscribe: ${unsubscribeUrl}` : "",
  ].join("\n");

  return {
    subject, html, text,
    attachments: [{ filename: "event.ics", content: icsText(cal, `${rsvpId}@mt-rsvp`), contentType: "text/calendar; charset=utf-8; method=PUBLISH" }],
  };
}

let transporter = null;
function getTransport(user, pass) {
  if (!transporter) transporter = nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
  return transporter;
}

async function send({ to, msg, settings, gmailUser, gmailPass, unsubscribeUrl }) {
  const site = settings.siteName || "Philip Lee's Music Program";
  return getTransport(gmailUser, gmailPass).sendMail({
    from: { name: site, address: gmailUser },
    to,
    replyTo: settings.replyTo || undefined,
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
    attachments: msg.attachments,
    headers: unsubscribeUrl ? { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {},
  });
}

module.exports = { buildMessage, send, unsubUrl, unsubToken, emailKey, escHtml };
