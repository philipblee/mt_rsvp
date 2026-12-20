// v1.36: fill the event form from pasted text or a saved web page (.html/.htm/.mhtml/.txt).
// Used for Meetup drafts, which only organizers can see, so the URL import can't read them.
// Runs only in the browser page. Nothing is sent anywhere.
import { etInputToDate } from "./time.js";

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON = "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
const DATE_RE = new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "gi");
const NUM_DATE_RE = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g;
const TIME_RE = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\b\.?/gi;
const WEEKDAY_LINE = /^(mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s/i;

const SKIP_LINE = /^(skip to (main )?content|meetup|draft|preview|edit( event)?|manage( event)?|log ?in|sign ?up|start a new group|explore|messages|notifications|home|back|share|copy link|publish( event)?|save( draft)?|cancel|read more|show more|see more|see all|add to calendar|hosted by|details|attend|rsvp|this event is a draft.*|your event is a draft.*|only (you|organizers).*)$/i;
const DESC_END = /^(attendees?\b|photos?\b|comments?\b|discussions?\b|related topics|similar events|events near|you may also like|find us also at|show more events|hosted by\b|add to calendar|share this event|more events in|explore more events|from your network)/i;

export function decodeEntities(s) {
  return String(s || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// Chrome "Save as single file" (.mhtml): pull out the HTML part and undo quoted-printable.
function fromMhtml(s) {
  if (!/^MIME-Version:/im.test(s.slice(0, 2000)) || !/Content-Type:\s*text\/html/i.test(s)) return s;
  const i = s.search(/Content-Type:\s*text\/html/i);
  let part = s.slice(i);
  const body = part.search(/\r?\n\r?\n/);
  const head = part.slice(0, body);
  part = part.slice(body).replace(/\r?\n------MultipartBoundary[\s\S]*$/, "");
  if (/quoted-printable/i.test(head)) {
    part = part.replace(/=\r?\n/g, "");
    const bytes = [];
    for (let k = 0; k < part.length; k++) {
      if (part[k] === "=" && /^[0-9A-F]{2}$/i.test(part.substr(k + 1, 2))) { bytes.push(parseInt(part.substr(k + 1, 2), 16)); k += 2; } else bytes.push(part.charCodeAt(k) & 0xff);
    }
    part = new TextDecoder("utf-8").decode(new Uint8Array(bytes));
  }
  return part;
}

export function looksLikeHtml(s) { return /<(html|body|div|script|meta|p)\b/i.test(s.slice(0, 50000)); }

function findMeetupLink(s) {
  const m = s.match(/https?:\/\/(?:www\.)?meetup\.com\/([A-Za-z0-9_-]+)\/events\/(\d+)/);
  return m ? { meetupUrl: `https://www.meetup.com/${m[1]}/events/${m[2]}/`, meetupEventId: m[2] } : null;
}

function findEventObject(node, id, depth = 0) {
  if (!node || typeof node !== "object" || depth > 14) return null;
  if (typeof node.title === "string" && node.dateTime && (!id || String(node.id) === String(id))) return node;
  for (const v of Object.values(node)) {
    const hit = findEventObject(v, id, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function fromNextData(html, id) {
  const m = html.match(/<script[^>]*id=["']?__NEXT_DATA__["']?[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  let data;
  try { data = JSON.parse(m[1]); } catch { return null; }
  const ev = (data.props && data.props.pageProps && data.props.pageProps.event) || findEventObject(data, id) || findEventObject(data, null);
  if (!ev || !ev.title) return null;
  return { title: ev.title, description: ev.description || "", startsAt: ev.dateTime ? new Date(ev.dateTime) : null, endsAt: ev.endTime ? new Date(ev.endTime) : null };
}

function fromJsonLd(html) {
  const re = /<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    const items = Array.isArray(data) ? data : data["@graph"] || [data];
    for (const it of items) {
      if ([].concat(it["@type"] || []).some((t) => /Event$/.test(t))) {
        return { title: it.name, description: it.description || "", startsAt: it.startDate ? new Date(it.startDate) : null, endsAt: it.endDate ? new Date(it.endDate) : null };
      }
    }
  }
  return null;
}

export function htmlToText(html) {
  return decodeEntities(String(html)
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|div|h[1-6]|li|ul|ol|section|article|header|footer|main|aside|tr|table|time|button|a)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, ""))
    .replace(/[ \t\u00a0]+/g, " ")
    .split("\n").map((l) => l.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function to24(h, min, ap) {
  let hh = +h % 12;
  if (/p/i.test(ap)) hh += 12;
  return `${String(hh).padStart(2, "0")}:${String(min || "00").padStart(2, "0")}`;
}

function ymd(y, mo, d) { return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`; }

// Finds the event date. Prefers a date that has a time right after it (Meetup's "Saturday, January 16, 2027 · 7:00 PM to 9:00 PM EST").
function findDateTime(text, now) {
  const cands = [];
  for (const m of text.matchAll(DATE_RE)) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    const d = +m[2];
    if (!mo || d < 1 || d > 31) continue;
    let y = m[3] ? +m[3] : null;
    if (!y) { // no year: next time this date comes round
      y = now.getFullYear();
      if (new Date(y, mo - 1, d) < new Date(now.getFullYear(), now.getMonth(), now.getDate())) y++;
    }
    cands.push({ index: m.index, end: m.index + m[0].length, date: ymd(y, mo, d), hadYear: !!m[3] });
  }
  for (const m of text.matchAll(NUM_DATE_RE)) {
    if (+m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) cands.push({ index: m.index, end: m.index + m[0].length, date: ymd(m[3], m[1], m[2]), hadYear: true });
  }
  cands.sort((a, b) => a.index - b.index);
  let best = null;
  for (const c of cands) {
    const after = text.slice(c.end, c.end + 120);
    const times = [...after.matchAll(TIME_RE)];
    if (times.length) {
      const start = times[0];
      const between = times[1] ? after.slice(start.index + start[0].length, times[1].index) : "";
      const end = times[1] && /^\s*(to|-|–|—|until)\s*$/i.test(between) ? times[1] : null;
      best = { ...c, start: to24(start[1], start[2], start[3]), end: end ? to24(end[1], end[2], end[3]) : null };
      break;
    }
  }
  if (!best && cands.length) best = { ...(cands.find((c) => c.hadYear) || cands[0]), start: null, end: null };
  return best;
}

function cleanLines(lines) {
  const out = lines.filter((l) => !/^(read more|show more|see more)$/i.test(l));
  while (out.length && !out[0]) out.shift();
  while (out.length && !out[out.length - 1]) out.pop();
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function parseText(raw, now = new Date(), titleHint = "") {
  const text = String(raw || "").replace(/\r\n?/g, "\n").replace(/[ \t\u00a0]+/g, " ");
  const lines = text.split("\n").map((l) => l.trim());
  const isDateLine = (l) => WEEKDAY_LINE.test(l) && new RegExp(MON, "i").test(l) || (new RegExp(`^${MON}\\s+\\d`, "i").test(l) && l.length < 60) || (/^\d{1,2}(:\d{2})?\s*[ap]\.?m/i.test(l) && l.length < 60);

  let titleIdx = titleHint ? lines.indexOf(titleHint) : -1;
  if (!titleHint || titleIdx < 0) titleIdx = lines.findIndex((l) => l && l.length >= 3 && l.length <= 140 && !SKIP_LINE.test(l) && !isDateLine(l) && !/^https?:\/\//i.test(l) && (!titleHint || l === titleHint));
  if (titleHint && titleIdx < 0) titleIdx = lines.findIndex((l) => l && l.length >= 3 && l.length <= 140 && !SKIP_LINE.test(l) && !isDateLine(l) && !/^https?:\/\//i.test(l));
  const title = titleHint || (titleIdx >= 0 ? lines[titleIdx] : "");

  // Description: after a "Details" heading if there is one, else everything after the title.
  let from = lines.findIndex((l) => /^details$/i.test(l));
  from = from >= 0 ? from + 1 : titleIdx + 1;
  const desc = [];
  for (let i = from; i < lines.length && from > 0; i++) {
    const l = lines[i];
    if (DESC_END.test(l)) break;
    if (isDateLine(l) || SKIP_LINE.test(l)) continue;
    desc.push(l);
  }

  const dt = findDateTime(text, now);
  return {
    title,
    description: cleanLines(desc),
    startsAt: dt && dt.start ? etInputToDate(`${dt.date}T${dt.start}`) : null,
    endsAt: dt && dt.end ? etInputToDate(`${dt.date}T${dt.end}`) : null,
    dateOnly: dt && !dt.start ? dt.date : null,
  };
}

// Main entry. Returns { title, description, startsAt, endsAt, dateOnly, meetupUrl, meetupEventId, how }.
export function parseEventPaste(input, now = new Date()) {
  let s = fromMhtml(String(input || ""));
  const link = findMeetupLink(s) || {};
  if (looksLikeHtml(s)) {
    const structured = fromNextData(s, link.meetupEventId) || fromJsonLd(s);
    if (structured && structured.title) {
      return {
        title: decodeEntities(structured.title).trim(),
        description: decodeEntities(structured.description).replace(/\r\n/g, "\n").trim(),
        startsAt: structured.startsAt && !isNaN(structured.startsAt) ? structured.startsAt : null,
        endsAt: structured.endsAt && !isNaN(structured.endsAt) ? structured.endsAt : null,
        dateOnly: null, ...link, how: "page data",
      };
    }
    // Title: the page's main heading, else its og:title / <title> (minus "| Meetup").
    const h1 = s.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const og = s.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i) || s.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const hint = htmlToText((h1 && h1[1]) || (og && og[1]) || "").replace(/\s*\|\s*Meetup\s*$/i, "").split("\n")[0].trim();
    return { ...parseText(htmlToText(s), now, hint), ...link, how: "text" };
  }
  return { ...parseText(s, now), ...link, how: "text" };
}
