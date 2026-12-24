// Two-way sync of thoughts and drafts with a PRIVATE GitHub repo, one Markdown file per item:
//   thoughts/<id>.md   drafts/<id>.md
// Each sync makes at most one commit. If both sides changed the same item,
// the newer edit wins and the other version is kept as a "conflict copy".
import { splitRepo, gitBlobSha } from './github.js';
import { parseNotesFile, notesPathFor, notesContentFor, newId } from './post.js';

const MODE = '100644';

function conflictCopy(item) {
  const copy = { ...item, id: newId(), dirty: true, remoteSha: null, deleted: false };
  copy.notesPath = notesPathFor(copy);
  copy.updatedAt = new Date().toISOString();
  if (copy.kind === 'thought') copy.text = `(conflict copy) ${copy.text || ''}`;
  else {
    copy.title = `${copy.title || 'Untitled'} (conflict copy)`;
    copy.branch = null; copy.prNumber = null; copy.prUrl = null; copy.pendingPath = null;
  }
  return copy;
}

async function ensureInitialised(gh, o, r) {
  await gh.putFile(o, r, 'README.md', {
    message: 'Start notes for the writer app',
    text: '# Writer notes\n\nThoughts and drafts synced by the You Won\'t Get It writer app. Keep this repo private.\n',
  });
}

export async function syncNotes({ gh, notesRepo, store, now = () => new Date() }) {
  const { owner: o, repo: r } = splitRepo(notesRepo);
  const info = await gh.repo(o, r);
  if (!info.private) {
    throw new Error(`${notesRepo} is public. Thoughts only sync to a private repo.`);
  }
  const branch = info.default_branch || 'main';
  const summary = { pulled: 0, pushed: 0, deleted: 0, conflicts: 0 };

  for (let attempt = 0; attempt < 3; attempt++) {
    let head;
    try {
      head = await gh.getRef(o, r, branch);
    } catch (e) {
      if (e.status !== 409) throw e; // 409 = empty repository
      head = null;
    }
    if (!head) {
      await ensureInitialised(gh, o, r);
      continue;
    }
    const commit = await gh.getCommit(o, r, head);
    const tree = await gh.getTree(o, r, commit.tree.sha);
    const remote = new Map();
    for (const e of tree.tree || []) {
      if (e.type === 'blob' && /^(thoughts|drafts)\/[^/]+\.md$/.test(e.path)) remote.set(e.path, e.sha);
    }

    // 1. Bring in remote changes.
    const local = await store.all();
    const byPath = new Map(local.map((it) => [it.notesPath || notesPathFor(it), it]));
    for (const [path, sha] of remote) {
      const item = byPath.get(path);
      if (item && item.remoteSha === sha) continue;
      const parsed = parseNotesFile(await gh.getBlobText(o, r, sha));
      if (!parsed || !parsed.id) continue;
      const incoming = { ...parsed, notesPath: path, remoteSha: sha, dirty: false, deleted: false };
      if (!item || !item.dirty || item.deleted) {
        await store.put(incoming);
        summary.pulled++;
      } else if (String(parsed.updatedAt) > String(item.updatedAt)) {
        await store.put(conflictCopy(item));
        await store.put(incoming);
        summary.pulled++; summary.conflicts++;
      } else {
        await store.put(conflictCopy(incoming));
        await store.put({ ...item, remoteSha: sha });
        summary.conflicts++;
      }
    }

    // 2. Files removed on another device.
    for (const item of await store.all()) {
      const path = item.notesPath || notesPathFor(item);
      if (item.remoteSha && !remote.has(path)) {
        if (!item.dirty || item.deleted) { await store.delete(item.id); summary.deleted++; }
        else await store.put({ ...item, remoteSha: null });
      }
    }

    // 3. Push local changes in one commit.
    const dirty = (await store.all()).filter((it) => it.dirty);
    const entries = [];
    const pushed = [];
    for (const item of dirty) {
      const path = item.notesPath || notesPathFor(item);
      if (item.deleted) {
        if (remote.has(path)) entries.push({ path, mode: MODE, type: 'blob', sha: null });
        pushed.push({ item, sha: null });
      } else {
        const content = notesContentFor(item);
        entries.push({ path, mode: MODE, type: 'blob', content });
        pushed.push({ item, sha: await gitBlobSha(content) });
      }
    }
    if (entries.length) {
      const newTree = await gh.createTree(o, r, commit.tree.sha, entries);
      const stamp = now().toISOString().replace('T', ' ').slice(0, 16);
      const c = await gh.createCommit(o, r, `Writer sync ${stamp}`, newTree.sha, [head]);
      try {
        await gh.updateRef(o, r, branch, c.sha);
      } catch (e) {
        if (e.status === 422 || e.status === 409) continue; // another device synced first; go again
        throw e;
      }
    }
    for (const { item, sha } of pushed) {
      const latest = await store.get(item.id);
      if (!latest) continue;
      if (item.deleted) { await store.delete(item.id); continue; }
      const unchangedSince = latest.updatedAt === item.updatedAt;
      await store.put({ ...latest, remoteSha: sha, dirty: !unchangedSince, notesPath: item.notesPath || notesPathFor(item) });
      summary.pushed++;
    }
    return summary;
  }
  throw new Error('Sync kept colliding with another device. Try again in a moment.');
}
