// Builds and sends confirmation and reminder emails through Gmail (app password).
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const { mdToHtml, mdToText } = require("./md");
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

// Unguessable per-RSVP token for the "change or cancel" link (nothing stored).
function rsvpToken(rsvpId, secret) {
  return crypto.createHmac("sha256", secret).update(`rsvp:${rsvpId}`).digest("base64url").slice(0, 32);
}

const DEFAULT_SITE_URL = "https://philipblee.github.io/mt_rsvp/";
// v1.38: series. Music programs keep the site name as the email heading; Special Programs use the series name.
const SERIES_DEFAULTS = { music: "MT Music Program", special: "MT Special Programs" };
function seriesName(key, settings) {
  const names = (settings && settings.seriesNames) || {};
  return String(names[key] || "").trim() || SERIES_DEFAULTS[key] || SERIES_DEFAULTS.music;
}
function headerName(ev, settings) {
  return ev && ev.series === "special" ? seriesName("special", settings) : (settings.siteName || "Philip Lee's Music Program");
}
function siteUrl(settings) {
  let u = (settings && settings.siteUrl) || DEFAULT_SITE_URL;
  if (!u.endsWith("/")) u += "/";
  return u;
}
function manageUrl(rsvpId, secret, settings) {
  return `${siteUrl(settings)}?manage=${encodeURIComponent(rsvpId)}&t=${rsvpToken(rsvpId, secret)}`;
}
function inviteUrl(settings, { token, eventId, mode }) {
  const q = new URLSearchParams();
  if (token) q.set("g", token);
  if (eventId) q.set("e", eventId);
  if (mode) q.set("mode", mode);
  return `${siteUrl(settings)}?${q}`;
}

function button(href, label, primary = true) {
  return `<a href="${escHtml(href)}" style="display:inline-block;margin:4px 8px 4px 0;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;${primary ? "background:#8c2f39;color:#fff" : "background:#fff;color:#8c2f39;border:2px solid #8c2f39"}">${escHtml(label)}</a>`;
}

function unsubUrl(email, secret) {
  const project = process.env.GCLOUD_PROJECT || JSON.parse(process.env.FIREBASE_CONFIG || "{}").projectId;
  return `https://us-central1-${project}.cloudfunctions.net/unsubscribe?e=${encodeURIComponent(email)}&t=${unsubToken(email, secret)}`;
}

/**
 * kind: "ack" | "updated" | "reminder24" | "reminder3"
 */
function buildMessage({ kind, ev, rsvp, rsvpId, zoomLink, settings, unsubscribeUrl, manageLink }) {
  const zoom = rsvp.mode === "zoom";
  const t = eventTimes(ev);
  const start = zoom ? t.zoom : t.doors;
  const cal = calendarInfo(ev, rsvp.mode, zoomLink);
  const site = headerName(ev, settings);
  const location = ev.location || DEFAULT_LOCATION;
  const when = `${fmtDate(start)} at ${timeWithLocal(start, rsvp.timeZone)}`;

  const subject = {
    ack: `You're on the list: ${ev.title}`,
    updated: `RSVP updated: ${ev.title}`,
    reminder24: `Tomorrow: ${ev.title}`,
    reminder3: `Starting soon: ${ev.title}`,
  }[kind];
  const intro = {
    ack: `Thanks for your RSVP, ${rsvp.firstName}! You're on the list.`,
    updated: `Hi ${rsvp.firstName}, your RSVP is updated. Here are the details.`,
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
${manageLink ? `<p>Plans changed? ${button(manageLink, "Change or cancel RSVP", false)}</p>` : ""}
<p style="color:#6b6259;font-size:13px;margin-top:24px;border-top:1px solid #eee;padding-top:12px">
You're receiving this because you RSVP'd for ${escHtml(ev.title)} at Millennium Tower, 1 Franklin Street.
${manageLink ? "Questions? Just reply to this email." : "Need to change your RSVP? Just reply to this email."}<br>
${unsubscribeUrl ? `<a href="${escHtml(unsubscribeUrl)}" style="color:#6b6259">Unsubscribe from reminders and announcements</a>` : ""}
</p></body></html>`;

  const text = [
    site, "", intro, "",
    ...lines.map(([k, v]) => `${k}: ${v}`), "", note,
    zoom && zoomLink ? `\nYour Zoom link: ${zoomLink}\n` : "",
    `Add to Google Calendar: ${googleUrl(cal)}`,
    `Add to Outlook: ${outlookUrl(cal)}`, "",
    manageLink ? `Change or cancel your RSVP: ${manageLink}\n` : "",
    `You're receiving this because you RSVP'd for ${ev.title}. Reply to this email to change your RSVP.`,
    unsubscribeUrl ? `Unsubscribe: ${unsubscribeUrl}` : "",
  ].join("\n");

  return {
    subject, html, text,
    attachments: [{ filename: "event.ics", content: icsText(cal, `${rsvpId}@mt-rsvp`), contentType: "text/calendar; charset=utf-8; method=PUBLISH" }],
  };
}

// Invitation to an upcoming program, with personal one-tap RSVP buttons.
function buildInvite({ ev, person, settings, links, unsubscribeUrl }) {
  const t = eventTimes(ev);
  const site = headerName(ev, settings);
  const location = ev.location || DEFAULT_LOCATION;
  const hi = person.firstName ? `Hi ${person.firstName},` : "Hi,";
  const desc = String(ev.description || "").trim();
  // Cut long descriptions at a paragraph break when possible, so Markdown isn't split mid-way.
  const para = desc.lastIndexOf("\n\n", 500);
  const short = desc.length <= 500 ? desc : para > 150 ? desc.slice(0, para) + "\n\n…" : desc.slice(0, 500).replace(/\s+\S*$/, "") + "…";
  const cover = (ev.images || []).find((i) => i.isCover) || (ev.images || [])[0] || (ev.imageUrl ? { url: ev.imageUrl } : null);
  const lines = [
    ["When", `${fmtDate(t.doors)}`],
    ["Doors & appetizers", `${fmtTime(t.doors)} ET`],
    ["Program starts", `${fmtTime(t.zoom)} ET${ev.zoomEnabled ? " (also on Zoom)" : ""}`],
    ["Where", location],
  ];
  const subject = `You're invited: ${ev.title}, ${t.doors.toLocaleDateString("en-US", { timeZone: ET, weekday: "short", month: "short", day: "numeric" })}`;
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.5;color:#1f1b16;max-width:560px;margin:0 auto;padding:16px">
<h2 style="font-family:Georgia,serif;color:#8c2f39;margin:0 0 12px">${escHtml(site)}</h2>
${cover ? `<img src="${escHtml(cover.url)}" alt="" style="width:100%;max-width:560px;border-radius:8px;margin-bottom:12px">` : ""}
<p>${escHtml(hi)}</p>
<p>You're invited to our next program: <strong>${escHtml(ev.title)}</strong>${ev.theme ? ` (${escHtml(ev.theme)})` : ""}.</p>
<table style="border-collapse:collapse;margin:8px 0">${lines.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#6b6259;vertical-align:top">${escHtml(k)}</td><td style="padding:4px 0"><strong>${escHtml(v)}</strong></td></tr>`).join("")}</table>
${short ? `<div style="margin:12px 0">${mdToHtml(short)}</div>` : ""}
<p style="margin:20px 0 4px"><strong>Coming? One tap to RSVP:</strong></p>
<p>${button(links.inPerson, "RSVP in person")}${links.zoom ? button(links.zoom, "RSVP on Zoom", false) : ""}</p>
${links.decline ? `<p style="font-size:14px;color:#6b6259">Can't make it? <a href="${escHtml(links.decline)}" style="color:#6b6259">Let me know</a>.</p>` : ""}
<p style="font-size:14px;color:#6b6259">Your details are already filled in, so you just confirm. <a href="${escHtml(links.page)}" style="color:#6b6259">See the program page</a>.</p>
<p style="color:#6b6259;font-size:13px;margin-top:24px;border-top:1px solid #eee;padding-top:12px">
These RSVP buttons are personal to you, so please share the program page instead of this email.<br>
${unsubscribeUrl ? `<a href="${escHtml(unsubscribeUrl)}" style="color:#6b6259">Unsubscribe from announcements</a>` : ""}
</p></body></html>`;
  const text = [
    site, "", hi, "", `You're invited to our next program: ${ev.title}${ev.theme ? ` (${ev.theme})` : ""}.`, "",
    ...lines.map(([k, v]) => `${k}: ${v}`), "", mdToText(short), "",
    `RSVP in person: ${links.inPerson}`,
    links.zoom ? `RSVP on Zoom: ${links.zoom}` : "",
    links.decline ? `Can't make it? Let me know: ${links.decline}` : "",
    "", "These links are personal to you, so please share the program page instead:", links.page,
    unsubscribeUrl ? `\nUnsubscribe: ${unsubscribeUrl}` : "",
  ].join("\n");
  return { subject, html, text, attachments: [] };
}

let transporter = null;
function getTransport(user, pass) {
  if (!transporter) {
    // Local emulator with the placeholder account: log emails instead of sending.
    const fake = process.env.FUNCTIONS_EMULATOR === "true" && /@example\.com$/.test(user || "");
    transporter = fake ? nodemailer.createTransport({ jsonTransport: true }) : nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
  }
  return transporter;
}

async function send({ to, msg, settings, gmailUser, gmailPass, unsubscribeUrl }) {
  const site = settings.siteName || "Philip Lee's Music Program";
  const info = await getTransport(gmailUser, gmailPass).sendMail({
    from: { name: site, address: gmailUser },
    to,
    replyTo: settings.replyTo || undefined,
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
    attachments: msg.attachments,
    headers: unsubscribeUrl ? { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {},
  });
  if (info.message && process.env.FUNCTIONS_EMULATOR === "true") console.log("EMULATED EMAIL", to, msg.subject, "\n" + msg.text);
  return info;
}

module.exports = {
  buildMessage, buildInvite, send, unsubUrl, unsubToken, emailKey, escHtml,
  rsvpToken, manageUrl, inviteUrl, siteUrl, seriesName, headerName,
};
