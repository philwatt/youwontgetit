import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../../static/write/js/markdown.js';

test('renders the basics', () => {
  const html = renderMarkdown('# Title\n\nSome **bold** and _soft_ text with `code`.\n\n- one\n- two\n\n> quoted\n\n[link](https://example.com)');
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>soft<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<blockquote><p>quoted<\/p><\/blockquote>/);
  assert.match(html, /<a href="https:\/\/example.com"/);
});

test('never lets HTML or script links through', () => {
  const html = renderMarkdown('<script>alert(1)</script>\n\n[x](javascript:alert(1)) <img src=x onerror=alert(1)>');
  assert.doesNotMatch(html, /<script|<img src=x|href="javascript/i);
  assert.match(html, /&lt;script&gt;/);
});

test('code fences keep their content literally', () => {
  assert.match(renderMarkdown('```\n**not bold**\n```'), /<pre><code>\*\*not bold\*\*<\/code><\/pre>/);
});
