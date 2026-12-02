// Reads a public Meetup event page and returns prefill fields. Never writes Firestore.
const crypto = require("crypto");

const PAGE_HOSTS = new Set(["www.meetup.com", "meetup.com"]);
const IMG_HOSTS = new Set(["secure.meetupstatic.com", "secure-content.meetupstatic.com"]);
const UA = "Mozilla/5.0 (compatible; MTMusicProgramRSVP/1.0)";

function parseMeetupUrl(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { return null; }
  if (u.protocol !== "https:" || !PAGE_HOSTS.has(u.hostname)) return null;
  const m = u.pathname.match(/^\/([A-Za-z0-9_-]+)\/events\/(\d+)\/?$/);
  if (!m) return null;
  return { group: m[1], id: m[2], url: `https://www.meetup.com/${m[1]}/events/${m[2]}/` };
}

async function fetchWithHostCheck(url, hosts, opts = {}) {
  let current = url;
  for (let i = 0; i < 4; i++) {
    const host = new URL(current).hostname;
    if (!hosts.has(host)) throw new Error(`Blocked host ${host}`);
    const res = await fetch(current, { redirect: "manual", headers: { "User-Agent": UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(10000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location"), current).toString();
      continue;
    }
    return res;
  }
  throw new Error("Too many redirects");
}

function findEventObject(node, id, depth = 0) {
  if (!node || typeof node !== "object" || depth > 12) return null;
  if (node.title && node.dateTime && (!id || String(node.id) === String(id))) return node;
  for (const v of Object.values(node)) {
    const hit = findEventObject(v, id, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function fromNextData(html, id) {
  const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  let data;
  try { data = JSON.parse(m[1]); } catch { return null; }
  const ev = (data.props && data.props.pageProps && data.props.pageProps.event) || findEventObject(data, id);
  if (!ev) return null;
  const photo = ev.featuredEventPhoto || {};
  return {
    title: ev.title,
    description: ev.description || "",
    startsAt: ev.dateTime ? new Date(ev.dateTime).toISOString() : null,
    endsAt: ev.endTime ? new Date(ev.endTime).toISOString() : null,
    timezone: ev.timezone || "America/New_York",
    image: photo.source || photo.highResUrl || null,
  };
}

function fromJsonLd(html) {
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    const items = Array.isArray(data) ? data : data["@graph"] || [data];
    for (const it of items) {
      const type = [].concat(it["@type"] || []);
      if (type.some((t) => /Event$/.test(t))) {
        const imgs = [].concat(it.image || []).map((x) => (typeof x === "string" ? x : x.url)).filter(Boolean);
        return {
          title: it.name,
          description: it.description || "",
          startsAt: it.startDate ? new Date(it.startDate).toISOString() : null,
          endsAt: it.endDate ? new Date(it.endDate).toISOString() : null,
          timezone: "America/New_York",
          image: imgs[imgs.length - 1] || null,
        };
      }
    }
  }
  return null;
}

function decodeEntities(s) {
  return String(s || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
}

async function importMeetup(rawUrl, bucket) {
  const parsed = parseMeetupUrl(rawUrl);
  if (!parsed) throw new Error("That doesn't look like a Meetup event link (https://www.meetup.com/<group>/events/<id>/).");
  const res = await fetchWithHostCheck(parsed.url, PAGE_HOSTS, { headers: { Accept: "text/html" } });
  if (!res.ok) throw new Error(`Meetup returned ${res.status}`);
  const html = await res.text();
  const ev = fromNextData(html, parsed.id) || fromJsonLd(html);
  if (!ev || !ev.title) throw new Error("Couldn't find event details on that page.");

  let imageUrl = null;
  if (ev.image) {
    try {
      const imgRes = await fetchWithHostCheck(ev.image, IMG_HOSTS);
      const type = imgRes.headers.get("content-type") || "image/jpeg";
      if (imgRes.ok && type.startsWith("image/")) {
        const buf = Buffer.from(await imgRes.arrayBuffer());
        if (buf.length < 10 * 1024 * 1024) {
          const token = crypto.randomUUID();
          const path = `event-images/imports/${parsed.id}-${Date.now()}.jpg`;
          await bucket.file(path).save(buf, { contentType: type, metadata: { metadata: { firebaseStorageDownloadTokens: token } } });
          imageUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
        }
      }
    } catch (e) { console.warn("image import failed", e.message); }
  }

  return {
    title: decodeEntities(ev.title).trim(),
    description: decodeEntities(ev.description).replace(/\r\n/g, "\n").trim(),
    startsAt: ev.startsAt,
    endsAt: ev.endsAt,
    timezone: ev.timezone,
    imageUrl,
    meetupUrl: parsed.url,
    meetupEventId: parsed.id,
  };
}

module.exports = { importMeetup, parseMeetupUrl, fromNextData, fromJsonLd };
