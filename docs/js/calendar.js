// Add-to-calendar helpers: Google, Outlook, and .ics.
// In-person uses the doors time; Zoom uses the program/Zoom time.
// The Zoom link is only passed in after getZoomLink returns.
import { DEFAULTS } from "./config.js";
import { toDate } from "./time.js";

export function calendarInfo(ev, mode, zoomLink = "") {
  const doors = toDate(ev.startsAt);
  const zoom = toDate(ev.zoomStartsAt) || new Date(doors.getTime() + DEFAULTS.zoomOffsetMin * 60000);
  const start = mode === "zoom" ? zoom : doors;
  const end = toDate(ev.endsAt) || new Date(zoom.getTime() + (DEFAULTS.defaultLengthMin - DEFAULTS.zoomOffsetMin) * 60000);
  const location = mode === "zoom" ? (zoomLink || "Zoom (link in your confirmation email)") : (ev.location || DEFAULTS.location);
  const details = mode === "zoom"
    ? `Join on Zoom: ${zoomLink || "see your confirmation email"}`
    : "Doors and appetizers for about the first 30 minutes, then the program.";
  return { title: ev.title, start, end, location, details, url: mode === "zoom" ? zoomLink : "" };
}

function stamp(d) { return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); }

export function googleUrl(c) {
  const q = new URLSearchParams({
    action: "TEMPLATE", text: c.title, dates: `${stamp(c.start)}/${stamp(c.end)}`,
    details: c.details, location: c.location,
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function outlookUrl(c) {
  const q = new URLSearchParams({
    path: "/calendar/action/compose", rru: "addevent", subject: c.title,
    startdt: c.start.toISOString(), enddt: c.end.toISOString(), body: c.details, location: c.location,
  });
  return `https://outlook.live.com/calendar/0/deeplink/compose?${q}`;
}

function esc(s) { return String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n"); }
function fold(line) {
  const out = [];
  while (line.length > 74) { out.push(line.slice(0, 74)); line = " " + line.slice(74); }
  out.push(line);
  return out.join("\r\n");
}

export function icsText(c, uid) {
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//MT Music Program//RSVP//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`, `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(c.start)}`, `DTEND:${stamp(c.end)}`,
    `SUMMARY:${esc(c.title)}`, `DESCRIPTION:${esc(c.details)}`, `LOCATION:${esc(c.location)}`,
    ...(c.url ? [`URL:${c.url}`] : []),
    "END:VEVENT", "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

export function downloadIcs(c, uid) {
  const blob = new Blob([icsText(c, uid)], { type: "text/calendar;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "event.ics";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
