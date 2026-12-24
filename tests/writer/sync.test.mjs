import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeGitHub } from './fake-github.mjs';
import { GitHub } from '../../static/write/js/github.js';
import { syncNotes } from '../../static/write/js/sync.js';
import { MemoryStore } from '../../static/write/js/store.js';
import { notesPathFor } from '../../static/write/js/post.js';

const NOTES = 'philwatt/youwontgetit-notes';
let clock = 0;
const iso = () => new Date(Date.UTC(2026, 11, 24, 1, 0, clock++)).toISOString();
function thought(id, text) {
  const t = { id, kind: 'thought', text, createdAt: iso(), usedIn: [], dirty: true };
  t.updatedAt = t.createdAt; t.notesPath = notesPathFor(t);
  return t;
}
function setup({ isPrivate = true, empty = false } = {}) {
  const fake = new FakeGitHub();
  const repo = fake.addRepo(NOTES, { isPrivate, files: empty ? null : { 'README.md': 'notes' } });
  const gh = new GitHub('tok', { fetchImpl: fake.fetch });
  return { fake, repo, gh, phone: new MemoryStore(), mac: new MemoryStore() };
}
const sync = (gh, store) => syncNotes({ gh, notesRepo: NOTES, store });

test('a thought caught on the phone shows up on the Mac', async () => {
  const { gh, repo, phone, mac } = setup();
  await phone.put(thought('t1', 'Trains are thinking time.'));
  const s1 = await sync(gh, phone);
  assert.equal(s1.pushed, 1);
  assert.match(repo.filesAt('main')['thoughts/t1.md'], /Trains are thinking time\./);
  const s2 = await sync(gh, mac);
  assert.equal(s2.pulled, 1);
  const got = await mac.get('t1');
  assert.equal(got.text, 'Trains are thinking time.');
  assert.equal(got.dirty, false);
  const again = await sync(gh, mac);
  assert.deepEqual(again, { pulled: 0, pushed: 0, deleted: 0, conflicts: 0 });
});

test('the remote blob id matches what the app computes, so nothing is re-downloaded', async () => {
  const { gh, repo, phone } = setup();
  await phone.put(thought('t1', 'x'));
  await sync(gh, phone);
  const before = repo.calls.length;
  await sync(gh, phone);
  assert.ok(!repo.calls.slice(before).some((c) => c.includes('/git/blobs/')), 'no blob downloads');
});

test('edits and deletes travel both ways', async () => {
  const { gh, repo, phone, mac } = setup();
  await phone.put(thought('t1', 'one'));
  await phone.put(thought('t2', 'two'));
  await sync(gh, phone); await sync(gh, mac);
  const t1 = await mac.get('t1');
  await mac.put({ ...t1, text: 'one, edited on the Mac', updatedAt: iso(), dirty: true });
  const t2 = await mac.get('t2');
  await mac.put({ ...t2, deleted: true, dirty: true, updatedAt: iso() });
  await sync(gh, mac);
  assert.equal(repo.filesAt('main')['thoughts/t2.md'], undefined);
  assert.equal(await mac.get('t2'), null);
  const s = await sync(gh, phone);
  assert.equal((await phone.get('t1')).text, 'one, edited on the Mac');
  assert.equal(await phone.get('t2'), null);
  assert.equal(s.deleted, 1);
});

test('when both devices edit the same thought, the newer wins and the other is kept', async () => {
  const { gh, phone, mac } = setup();
  await phone.put(thought('t1', 'original'));
  await sync(gh, phone); await sync(gh, mac);
  const a = await phone.get('t1');
  await phone.put({ ...a, text: 'phone version', updatedAt: iso(), dirty: true });
  const b = await mac.get('t1');
  await mac.put({ ...b, text: 'mac version', updatedAt: iso(), dirty: true });
  await sync(gh, phone);
  const s = await sync(gh, mac);
  assert.equal(s.conflicts, 1);
  const macItems = (await mac.all()).filter((i) => !i.deleted);
  assert.equal((await mac.get('t1')).text, 'mac version');
  assert.ok(macItems.some((i) => i.text === '(conflict copy) phone version'));
  await sync(gh, phone);
  const phoneTexts = (await phone.all()).map((i) => i.text).sort();
  assert.deepEqual(phoneTexts, ['(conflict copy) phone version', 'mac version']);
});

test('drafts sync too, with their PR details', async () => {
  const { gh, phone, mac } = setup();
  const p = { id: 'p1', kind: 'post', title: 'Draft on the train', date: '2026-12-24', publish: true, body: 'Half a thought.', description: '', extraLines: [], createdAt: iso(), branch: 'writer/x', pendingPath: 'content/posts/draft-on-the-train.md', prNumber: 4, prUrl: 'https://github.com/philwatt/youwontgetit/pull/4', dirty: true };
  p.updatedAt = p.createdAt; p.notesPath = notesPathFor(p);
  await phone.put(p);
  await sync(gh, phone); await sync(gh, mac);
  const got = await mac.get('p1');
  assert.equal(got.title, 'Draft on the train');
  assert.equal(got.body.trim(), 'Half a thought.');
  assert.equal(got.prNumber, 4);
  assert.equal(got.pendingPath, 'content/posts/draft-on-the-train.md');
});

test('if another device commits mid-sync, it retries instead of overwriting', async () => {
  const { gh, fake, repo, phone, mac } = setup();
  await mac.put(thought('m1', 'from mac'));
  await phone.put(thought('p1', 'from phone'));
  fake.beforeRefUpdate = () => { /* mac syncs first, in between */ };
  await sync(gh, mac);
  // phone sync where the ref moves just before its update
  let fired = false;
  fake.beforeRefUpdate = (r) => { fired = true; r.commitFiles('main', { 'thoughts/x.md': '---\nwriter_kind: thought\nwriter_id: "x"\ncreated: "a"\nupdated: "a"\nused_in: ""\n---\n\nsneaky\n' }, 'other', r.refs.get('main')); };
  await sync(gh, phone);
  assert.ok(fired);
  const files = repo.filesAt('main');
  assert.ok(files['thoughts/m1.md'] && files['thoughts/p1.md'] && files['thoughts/x.md']);
  assert.equal((await phone.get('x')).text, 'sneaky');
});

test('refuses to put private thoughts in a public repo', async () => {
  const { gh, phone } = setup({ isPrivate: false });
  await phone.put(thought('t1', 'secret'));
  await assert.rejects(sync(gh, phone), /public/);
});

test('an empty new repo gets a README and then syncs', async () => {
  const { gh, repo, phone } = setup({ empty: true });
  await phone.put(thought('t1', 'first'));
  await sync(gh, phone);
  const files = repo.filesAt('main');
  assert.ok(files['README.md']);
  assert.ok(files['thoughts/t1.md']);
});
