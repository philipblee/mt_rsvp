const test = require("node:test");
const assert = require("node:assert");
const { mdToHtml, mdToText } = require("../lib/md");

test("bold, italic, links", () => {
  const h = mdToHtml("Hello **Elvis** and *friends* at [the site](https://example.com) or https://x.org/a.");
  assert.match(h, /<strong>Elvis<\/strong>/);
  assert.match(h, /<em>friends<\/em>/);
  assert.match(h, /<a href="https:\/\/example.com"[^>]*>the site<\/a>/);
  assert.match(h, /<a href="https:\/\/x.org\/a"[^>]*>https:\/\/x.org\/a<\/a>\./);
});

test("lists, headings, paragraphs", () => {
  const h = mdToHtml("# Songs\n- Hound Dog\n- **Suspicious** Minds\n\n1. One\n2. Two\nline\nnext");
  assert.match(h, /<strong>Songs<\/strong>/);
  assert.match(h, /<ul[^>]*><li>Hound Dog<\/li><li><strong>Suspicious<\/strong> Minds<\/li><\/ul>/);
  assert.match(h, /<ol[^>]*><li>One<\/li><li>Two<\/li><\/ol>/);
  assert.match(h, /line<br>next/);
});

test("no HTML or script gets through", () => {
  const h = mdToHtml('<script>alert(1)</script> **<b>x</b>** [y](javascript:alert(1)) <img src=x onerror=alert(1)>');
  assert.doesNotMatch(h, /<script|<b>|<img|href="javascript/);
  assert.match(h, /&lt;script&gt;/);
});

test("leaves math and snake_case alone", () => {
  assert.equal(mdToText("5 * 3 * 2 and my_file_name"), "5 * 3 * 2 and my_file_name");
});

test("plain text strips markers", () => {
  assert.equal(mdToText("**Bold** _it_ [Site](https://a.b)\n\n- a\n- b"), "Bold it Site (https://a.b)\n\n• a\n• b");
});
