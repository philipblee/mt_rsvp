// Server-side copy of the calendar helpers (kept in sync with docs/js/calendar.js).
const ZOOM_OFFSET_MIN = 30;
const DEFAULT_LENGTH_MIN = 120;
const DEFAULT_LOCATION = "Millennium Tower, 1 Franklin Street, Boston";

function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v.toDate === "function") return v.toDate();
  return new Date(v);
}

function eventTimes(ev) {
  const doors = toDate(ev.startsAt);
  const zoom = toDate(ev.zoomStartsAt) || new Date(doors.getTime() + ZOOM_OFFSET_MIN * 60000);
  const end = toDate(ev.endsAt) || new Date(zoom.getTime() + (DEFAULT_LENGTH_MIN - ZOOM_OFFSET_MIN) * 60000);
  return { doors, zoom, end };
}

function calendarInfo(ev, mode, zoomLink = "") {
  const t = eventTimes(ev);
  const isZoom = mode === "zoom";
  return {
    title: ev.title,
    start: isZoom ? t.zoom : t.doors,
    end: t.end,
    location: isZoom ? zoomLink || "Zoom" : ev.location || DEFAULT_LOCATION,
    details: isZoom ? `Join on Zoom: ${zoomLink}` : "Doors and appetizers for about the first 30 minutes, then the program.",
    url: isZoom ? zoomLink : "",
  };
}

const stamp = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

function googleUrl(c) {
  const q = new URLSearchParams({ action: "TEMPLATE", text: c.title, dates: `${stamp(c.start)}/${stamp(c.end)}`, details: c.details, location: c.location });
  return `https://calendar.google.com/calendar/render?${q}`;
}

function outlookUrl(c) {
  const q = new URLSearchParams({ path: "/calendar/action/compose", rru: "addevent", subject: c.title, startdt: c.start.toISOString(), enddt: c.end.toISOString(), body: c.details, location: c.location });
  return `https://outlook.live.com/calendar/0/deeplink/compose?${q}`;
}

const esc = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
function fold(line) {
  const out = [];
  while (line.length > 74) { out.push(line.slice(0, 74)); line = " " + line.slice(74); }
  out.push(line);
  return out.join("\r\n");
}

function icsText(c, uid) {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//MT Music Program//RSVP//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(c.start)}`, `DTEND:${stamp(c.end)}`,
    `SUMMARY:${esc(c.title)}`, `DESCRIPTION:${esc(c.details)}`, `LOCATION:${esc(c.location)}`,
    ...(c.url ? [`URL:${c.url}`] : []),
    "END:VEVENT", "END:VCALENDAR",
  ].map(fold).join("\r\n") + "\r\n";
}

module.exports = { toDate, eventTimes, calendarInfo, googleUrl, outlookUrl, icsText, DEFAULT_LOCATION };
