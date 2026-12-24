import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeGitHub } from './fake-github.mjs';
import { GitHub } from '../../static/write/js/github.js';
import { sendToBlog, prStatus } from '../../static/write/js/publish.js';

const BLOG = 'philwatt/youwontgetit';
function setup() {
  const fake = new FakeGitHub();
  const repo = fake.addRepo(BLOG, { files: {
    'hugo.toml': 'title = "x"',
    'content/posts/first.md': '---\ntitle: "First"\ndate: 2026-03-27\ndraft: false\n---\n\nHello.\n',
  } });
  const gh = new GitHub('tok', { fetchImpl: fake.fetch });
  return { fake, repo, gh };
}
const post = (over = {}) => ({ id: '20261224-120000-ab12', kind: 'post', title: 'On trains', date: '2026-12-24', publish: true, body: 'Thinking on the VLine.', description: '', extraLines: [], ...over });

test('a new post goes to its own branch as a PR, never to main', async () => {
  const { gh, repo } = setup();
  const mainBefore = repo.refs.get('main');
  const res = await sendToBlog({ gh, blogRepo: BLOG, post: post() });
  assert.equal(res.path, 'content/posts/on-trains.md');
  assert.equal(res.prNumber, 1);
  assert.match(res.branch, /^writer\/on-trains-ab12$/);
  assert.equal(repo.refs.get('main'), mainBefore, 'main untouched');
  const file = repo.filesAt(res.branch)['content/posts/on-trains.md'];
  assert.equal(file, '---\ntitle: "On trains"\ndate: 2026-12-24\ndraft: false\n---\n\nThinking on the VLine.\n');
  assert.match(repo.pulls[0].body, /Merging this publishes/);
});

test('sending again updates the same PR, even after a title change', async () => {
  const { gh, repo } = setup();
  const p = post();
  const first = await sendToBlog({ gh, blogRepo: BLOG, post: p });
  Object.assign(p, { branch: first.branch, pendingPath: first.path, prNumber: first.prNumber, title: 'On trains, again', body: 'More.' });
  const second = await sendToBlog({ gh, blogRepo: BLOG, post: p });
  assert.equal(second.prNumber, 1);
  assert.equal(second.path, 'content/posts/on-trains.md');
  assert.equal(repo.pulls.length, 1);
  assert.match(repo.filesAt(first.branch)['content/posts/on-trains.md'], /More\./);
  const third = await sendToBlog({ gh, blogRepo: BLOG, post: p });
  assert.equal(third.unchanged, true);
});

test('another device without the saved path still finds the PR file', async () => {
  const { gh } = setup();
  const p = post();
  const first = await sendToBlog({ gh, blogRepo: BLOG, post: p });
  const res = await sendToBlog({ gh, blogRepo: BLOG, post: { ...p, branch: first.branch, title: 'Renamed', body: 'x' } });
  assert.equal(res.path, 'content/posts/on-trains.md');
});

test('a clashing file name gets a number instead of overwriting', async () => {
  const { gh } = setup();
  const res = await sendToBlog({ gh, blogRepo: BLOG, post: post({ title: 'First' }) });
  assert.equal(res.path, 'content/posts/first-2.md');
});

test('editing a published post changes that file in a PR', async () => {
  const { gh, repo } = setup();
  const res = await sendToBlog({ gh, blogRepo: BLOG, post: post({ title: 'First', blogPath: 'content/posts/first.md', date: '2026-03-27', body: 'Hello, edited.' }) });
  assert.equal(res.path, 'content/posts/first.md');
  assert.match(repo.pulls[0].title, /^Update post/);
  assert.match(repo.filesAt(res.branch)['content/posts/first.md'], /Hello, edited\./);
});

test('after Phil merges, the next send opens a fresh PR', async () => {
  const { gh, fake, repo } = setup();
  const p = post();
  const r1 = await sendToBlog({ gh, blogRepo: BLOG, post: p });
  fake.merge(BLOG, r1.prNumber);
  assert.equal(await prStatus(gh, BLOG, r1.prNumber), 'merged');
  assert.match(repo.filesAt('main')['content/posts/on-trains.md'], /VLine/);
  Object.assign(p, { blogPath: r1.path, branch: r1.branch, pendingPath: null, prNumber: null, body: 'Edited after publishing.' });
  const r2 = await sendToBlog({ gh, blogRepo: BLOG, post: p });
  assert.equal(r2.prNumber, 2);
  assert.notEqual(r2.branch, r1.branch);
  assert.equal(r2.path, 'content/posts/on-trains.md');
});

test('a post without a title is refused', async () => {
  const { gh } = setup();
  await assert.rejects(sendToBlog({ gh, blogRepo: BLOG, post: post({ title: '  ' }) }), /title/);
});
