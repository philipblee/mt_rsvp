// Time helpers. All events are scheduled in America/New_York (ET).
export const ET = "America/New_York";

export function viewerTz() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ET; } catch { return ET; }
}

export function fmtDate(d, tz = ET) {
  return d.toLocaleDateString("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

export function fmtShortDate(d, tz = ET) {
  return d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

export function fmtTime(d, tz = ET) {
  return d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
}

export function tzAbbr(d, tz = ET) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(d);
  const name = (p.find((x) => x.type === "timeZoneName") || {}).value || "";
  if (tz === ET) return "ET";
  return name;
}

// "6:30 PM ET" or "6:30 PM ET (4:30 PM MST your time)"
export function timeWithLocal(d, tz = viewerTz()) {
  const et = `${fmtTime(d, ET)} ET`;
  if (!tz || sameOffset(d, tz, ET)) return et;
  const sameDay = fmtShortDate(d, tz) === fmtShortDate(d, ET);
  const local = `${fmtTime(d, tz)} ${tzAbbr(d, tz)}${sameDay ? "" : ", " + fmtShortDate(d, tz)}`;
  return `${et} (${local} your time)`;
}

function offsetMs(date, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(date).map((x) => [x.type, x.value])
  );
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function sameOffset(d, a, b) { return offsetMs(d, a) === offsetMs(d, b); }

// "2026-12-16T18:00" (ET wall clock) -> Date
export function etInputToDate(s) {
  if (!s) return null;
  const [dp, tp] = s.split("T");
  const [y, m, day] = dp.split("-").map(Number);
  const [h, mi] = (tp || "00:00").split(":").map(Number);
  const guess = Date.UTC(y, m - 1, day, h, mi);
  let ts = guess - offsetMs(new Date(guess), ET);
  ts = guess - offsetMs(new Date(ts), ET);
  return new Date(ts);
}

// Date -> "2026-12-16T18:00" in ET, for <input type="datetime-local">
export function dateToEtInput(d) {
  if (!d) return "";
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: ET, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit",
    }).formatToParts(d).map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v.toDate === "function") return v.toDate();
  return new Date(v);
}
