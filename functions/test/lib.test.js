const test = require("node:test");
const assert = require("node:assert");
const { parseMeetupUrl, fromNextData, fromJsonLd } = require("../lib/meetup");
const { buildMessage, unsubToken } = require("../lib/mail");
const { icsText, calendarInfo } = require("../lib/calendar");

const ev = {
  title: "Holiday Songbook", theme: "Sinatra & friends", location: "Millennium Tower, 1 Franklin Street, Boston",
  startsAt: new Date("2026-12-16T23:00:00Z"), zoomStartsAt: new Date("2026-12-16T23:30:00Z"), endsAt: null,
};

test("meetup url validation", () => {
  assert.ok(parseMeetupUrl("https://www.meetup.com/bostonkaraoke/events/316355350/"));
  assert.ok(parseMeetupUrl("https://meetup.com/bostonkaraoke/events/316355350"));
  assert.equal(parseMeetupUrl("http://www.meetup.com/x/events/1/"), null);
  assert.equal(parseMeetupUrl("https://evil.com/x/events/1/"), null);
  assert.equal(parseMeetupUrl("https://www.meetup.com.evil.com/x/events/1/"), null);
});

test("parse __NEXT_DATA__", () => {
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { event: {
    id: "1", title: "Elvis Night", description: "Full text\nline 2", dateTime: "2026-09-16T18:00:00-04:00",
    endTime: "2026-09-16T20:30:00-04:00", featuredEventPhoto: { source: "https://secure.meetupstatic.com/photos/x.jpeg" } } } } })}</script>`;
  const r = fromNextData(html, "1");
  assert.equal(r.title, "Elvis Night");
  assert.equal(r.startsAt, "2026-09-16T22:00:00.000Z");
  assert.match(r.image, /meetupstatic/);
});

test("parse JSON-LD MusicEvent", () => {
  const html = `<script type="application/ld+json">${JSON.stringify({ "@type": "MusicEvent", name: "Bee Gees", startDate: "2026-11-18T18:00-05:00", image: ["a.jpg", "b.jpg"] })}</script>`;
  const r = fromJsonLd(html);
  assert.equal(r.title, "Bee Gees");
  assert.equal(r.image, "b.jpg");
});

test("in-person email has no zoom link; zoom email does", () => {
  const settings = { siteName: "Philip Lee's Music Program" };
  const ip = buildMessage({ kind: "ack", ev, rsvp: { firstName: "Ann", mode: "in-person", partySize: 2, timeZone: "America/Denver" }, rsvpId: "r1", zoomLink: "https://zoom.us/j/123", settings, unsubscribeUrl: "https://x/u" });
  assert.ok(!ip.html.includes("zoom.us") && !ip.text.includes("zoom.us") && !ip.attachments[0].content.includes("zoom.us"));
  assert.match(ip.text, /6:00 PM ET \(4:00 PM MST your time\)/);
  assert.match(ip.text, /Appetizers/);
  const zm = buildMessage({ kind: "reminder3", ev, rsvp: { firstName: "Bo", mode: "zoom", partySize: 1, timeZone: "America/New_York" }, rsvpId: "r2", zoomLink: "https://zoom.us/j/123", settings });
  assert.ok(zm.html.includes("https://zoom.us/j/123"));
  assert.match(zm.text, /Zoom starts: Wednesday, December 16, 2026 at 6:30 PM ET\n/);
  assert.match(zm.attachments[0].content, /DTSTART;TZID=America\/New_York:20261216T183000/);
});

test("html escaping", () => {
  const m = buildMessage({ kind: "ack", ev: { ...ev, title: "<script>x</script>" }, rsvp: { firstName: "<b>", mode: "in-person", partySize: 1 }, rsvpId: "r", settings: {} });
  assert.ok(!m.html.includes("<script>x"));
});

test("unsub token stable and case-insensitive", () => {
  assert.equal(unsubToken("A@B.com", "s"), unsubToken("a@b.com", "s"));
  assert.notEqual(unsubToken("a@b.com", "s"), unsubToken("a@b.com", "t"));
});

test("ics folding", () => {
  const t = icsText(calendarInfo({ ...ev, title: "x".repeat(200) }, "in-person"), "u");
  for (const line of t.split("\r\n")) assert.ok(line.length <= 75);
});
