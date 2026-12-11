// Safe, tiny Markdown for emails. Same rules as docs/js/md.js.
// mdToHtml escapes everything first-hand (no raw HTML passes through); mdToText strips the markers.

const INLINE = /\*\*(?=\S)([\s\S]+?)\*\*|__(?=\S)([\s\S]+?)__|\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)|(https?:\/\/[^\s<]*[^\s<.,;:!?)\]'"])|\*(?=[^\s*])([^*\n]*?[^\s*])\*|_(?=[^\s_])([^_\n]*?[^\s_])_(?![A-Za-z0-9_])/g;

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function walk(text, on) {
  let out = "", last = 0, m;
  const re = new RegExp(INLINE.source, "g");
  while ((m = re.exec(text))) {
    if (m[7] != null && /[A-Za-z0-9_]/.test(text[m.index - 1] || "")) { re.lastIndex = m.index + 1; continue; }
    out += on.text(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] != null || m[2] != null) out += on.bold(walk(m[1] ?? m[2], on));
    else if (m[3] != null) out += on.link(m[4], m[3]);
    else if (m[5] != null) out += on.link(m[5], m[5]);
    else out += on.em(walk(m[6] ?? m[7], on));
  }
  return out + on.text(text.slice(last));
}

const HTML = {
  text: esc,
  bold: (s) => `<strong>${s}</strong>`,
  em: (s) => `<em>${s}</em>`,
  link: (href, label) => `<a href="${esc(href)}" style="color:#8c2f39">${esc(label)}</a>`,
};
const TEXT = {
  text: (s) => s,
  bold: (s) => s,
  em: (s) => s,
  link: (href, label) => (label === href ? href : `${label} (${href})`),
};

function blocks(src) {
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

function mdToHtml(src) {
  return blocks(src).map((b) => {
    if (b.type === "ul" || b.type === "ol") {
      return `<${b.type} style="margin:0 0 12px;padding-left:22px">${b.lines.map((l) => `<li>${walk(l, HTML)}</li>`).join("")}</${b.type}>`;
    }
    const inner = b.lines.map((l) => walk(l, HTML)).join("<br>");
    return b.type === "h" ? `<p style="margin:0 0 8px"><strong>${inner}</strong></p>` : `<p style="margin:0 0 12px">${inner}</p>`;
  }).join("\n");
}

function mdToText(src) {
  return blocks(src).map((b) => {
    if (b.type === "ul") return b.lines.map((l) => `• ${walk(l, TEXT)}`).join("\n");
    if (b.type === "ol") return b.lines.map((l, i) => `${i + 1}. ${walk(l, TEXT)}`).join("\n");
    return b.lines.map((l) => walk(l, TEXT)).join("\n");
  }).join("\n\n");
}

module.exports = { mdToHtml, mdToText, blocks };
