// Tiny DOM builder. Always uses textContent for strings, so Firestore text can't inject HTML.
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// US phone numbers as 555-123-4567 (a leading 1 is dropped). Anything else is left as typed.
export function fmtPhone(x) {
  if (x == null) return x;
  const s = String(x).trim(), d = s.replace(/\D/g, "");
  const ten = d.length === 11 && d[0] === "1" ? d.slice(1) : d;
  if (s.startsWith("+") && !s.startsWith("+1")) return s; // international: leave alone
  return ten.length === 10 ? `${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}` : s;
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }
