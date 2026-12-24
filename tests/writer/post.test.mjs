import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, blogMarkdown, postFromBlogFile, parseNotesFile, thoughtFile, draftFile, parseFrontMatter } from '../../static/write/js/post.js';

test('slugify makes Hugo-friendly file names', () => {
  assert.equal(slugify("You Won't Get It. Too Bad, I Guess"), 'you-wont-get-it-too-bad-i-guess');
  assert.equal(slugify('Café  au lait!'), 'cafe-au-lait');
  assert.equal(slugify('   '), 'untitled');
});

test('blog Markdown matches the repo front matter style', () => {
  const md = blogMarkdown({ title: 'First "real" post', date: '2026-12-24', publish: true, body: 'Hello.\n\n' });
  assert.equal(md, '---\ntitle: "First \\"real\\" post"\ndate: 2026-12-24\ndraft: false\n---\n\nHello.\n');
  assert.match(blogMarkdown({ title: 'x', date: '2026-12-24', publish: false, body: '' }), /draft: true/);
});

test('existing posts (with blank lines in front matter) round-trip', () => {
  const src = '---\n\ntitle: "You Won\'t Get It. Too Bad, I Guess" \n\ndate: 2026-03-27\n\ndraft: false\n\n---\n\nThis site isn\'t for you.\n';
  const p = postFromBlogFile(src, 'content/posts/x.md');
  assert.equal(p.title, "You Won't Get It. Too Bad, I Guess");
  assert.equal(p.date, '2026-03-27');
  assert.equal(p.publish, true);
  assert.equal(p.body, "This site isn't for you.\n");
  const again = postFromBlogFile(blogMarkdown(p), p.blogPath);
  assert.equal(again.title, p.title);
  assert.equal(again.body.trim(), p.body.trim());
});

test('unknown front matter keys survive an edit', () => {
  const src = '---\ntitle: "T"\ndate: 2026-01-01\ndraft: false\ntags:\n  - a\nslug: "custom"\n---\nBody\n';
  const out = blogMarkdown(postFromBlogFile(src, 'p.md'));
  assert.match(out, /slug: "custom"/);
  assert.match(out, /tags:\n {2}- a/);
});

test('thought and draft notes files round-trip, and writer keys never reach the blog', () => {
  const t = { kind: 'thought', id: '20261224-1200-abcd', text: 'A thought\nover two lines', createdAt: '2026-12-24T01:00:00.000Z', updatedAt: '2026-12-24T01:00:00.000Z', usedIn: ['p1'] };
  const back = parseNotesFile(thoughtFile(t));
  assert.deepEqual({ ...back }, { ...t, kind: 'thought' });

  const p = { kind: 'post', id: 'p1', title: 'Hi', date: '2026-12-24', publish: true, description: '', body: 'Text', createdAt: 'c', updatedAt: 'u', branch: 'writer/hi-ab12', prNumber: 3, prUrl: 'https://x/3', pendingPath: 'content/posts/hi.md', extraFields: [], extraLines: [] };
  const file = draftFile(p);
  const pb = parseNotesFile(file);
  assert.equal(pb.id, 'p1'); assert.equal(pb.prNumber, 3); assert.equal(pb.pendingPath, 'content/posts/hi.md'); assert.equal(pb.body, 'Text\n');
  assert.doesNotMatch(blogMarkdown(pb), /writer_/);
  assert.ok(parseFrontMatter(file).fields.has('writer_id'));
});
