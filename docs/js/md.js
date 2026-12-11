// Safe, tiny Markdown for admin-written text (descriptions, recaps).
// Builds DOM nodes with textContent only, never innerHTML, so no HTML or scripts can get in.
// Supports: **bold**, __bold__, *italic*, _italic_, [text](https://link), bare https links,
// "- " or "* " bullets, "1. " numbered lists, "# " headings, blank line = new paragraph.

const INLINE = /\*\*(?=\S)([\s\S]+?)\*\*|__(?=\S)([\s\S]+?)__|\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)|(https?:\/\/[^\s<]*[^\s<.,;:!?)\]'"])|\*(?=[^\s*])([^*\n]*?[^\s*])\*|_(?=[^\s_])([^_\n]*?[^\s_])_(?![A-Za-z0-9_])/g;

function link(href, label) {
  const a = document.createElement("a");
  a.href = href;
  if (!href.startsWith("mailto:")) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  a.textContent = label;
  return a;
}

export function inline(text) {
  const out = [];
  let last = 0, m;
  const re = new RegExp(INLINE.source, "g");
  while ((m = re.exec(text))) {
    // _italic_ only at a word start (no lookbehind, so older iPhones/iPads still work)
    if (m[7] != null && /[A-Za-z0-9_]/.test(text[m.index - 1] || "")) { re.lastIndex = m.index + 1; continue; }
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[1] != null || m[2] != null) { const b = document.createElement("strong"); b.append(...inline(m[1] ?? m[2])); out.push(b); }
    else if (m[3] != null) out.push(link(m[4], m[3]));
    else if (m[5] != null) out.push(link(m[5], m[5]));
    else { const i = document.createElement("em"); i.append(...inline(m[6] ?? m[7])); out.push(i); }
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

// Splits text into blocks: {type:"p"|"h"|"ul"|"ol", lines:[...]}.
export function blocks(src) {
  const res = [];
  let cur = null;
  const push = (type) => { cur = { type, lines: [] }; res.push(cur); };
  for (const raw of String(src || "").replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    let m;
    if (!line.trim()) { cur = null; continue; }
    if ((m = line.match(/^\s{0,3}#{1,6}\s+(.*)$/))) { push("h"); cur.lines.push(m[1]); cur = null; continue; }
    if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) { if (cur?.type !== "ul") push("ul"); cur.lines.push(m[1]); continue; }
    if ((m = line.match(/^\s*\d{1,3}[.)]\s+(.*)$/))) { if (cur?.type !== "ol") push("ol"); cur.lines.push(m[1]); continue; }
    if (cur?.type !== "p") push("p");
    cur.lines.push(line);
  }
  return res;
}

// Returns a DocumentFragment with the rendered text.
export function renderMd(src) {
  const frag = document.createDocumentFragment();
  for (const b of blocks(src)) {
    let el;
    if (b.type === "ul" || b.type === "ol") {
      el = document.createElement(b.type);
      for (const l of b.lines) { const li = document.createElement("li"); li.append(...inline(l)); el.append(li); }
    } else {
      el = document.createElement(b.type === "h" ? "h4" : "p");
      b.lines.forEach((l, i) => { if (i) el.append(document.createElement("br")); el.append(...inline(l)); });
    }
    frag.append(el);
  }
  return frag;
}
