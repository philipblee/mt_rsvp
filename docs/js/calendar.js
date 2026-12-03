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

const VTIMEZONE = [
  "BEGIN:VTIMEZONE", "TZID:America/New_York",
  "BEGIN:DAYLIGHT", "TZOFFSETFROM:-0500", "TZOFFSETTO:-0400", "TZNAME:EDT", "DTSTART:19700308T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "END:DAYLIGHT",
  "BEGIN:STANDARD", "TZOFFSETFROM:-0400", "TZOFFSETTO:-0500", "TZNAME:EST", "DTSTART:19701101T020000", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU", "END:STANDARD",
  "END:VTIMEZONE",
];
// Wall-clock time in New York, e.g. 20261216T180000 (so calendars show the event in ET, not GMT)
function etStamp(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}`;
}
function stamp(d) { return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); }

export function googleUrl(c) {
  const q = new URLSearchParams({
    action: "TEMPLATE", text: c.title, dates: `${stamp(c.start)}/${stamp(c.end)}`, ctz: "America/New_York",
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
    ...VTIMEZONE,
    "BEGIN:VEVENT",
    `UID:${uid}`, `DTSTAMP:${stamp(new Date())}`, `DTSTART;TZID=America/New_York:${etStamp(c.start)}`, `DTEND;TZID=America/New_York:${etStamp(c.end)}`,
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
