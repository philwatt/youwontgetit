// An in-memory stand-in for the parts of the GitHub REST API the writer app uses.
// Lets the tests run the real sync and publish code without touching GitHub.
import { createHash, randomBytes } from 'node:crypto';

const blobSha = (text) => {
  const body = Buffer.from(text, 'utf8');
  return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest('hex');
};
const randSha = () => randomBytes(20).toString('hex');

class Repo {
  constructor({ owner, name, isPrivate, files }) {
    Object.assign(this, { owner, name, isPrivate, default_branch: 'main' });
    this.refs = new Map();
    this.commits = new Map();
    this.trees = new Map(); // sha -> Map(path -> blobSha)
    this.blobs = new Map();
    this.pulls = [];
    this.calls = [];
    if (files) this.commitFiles('main', files, 'init', null);
  }
  putTree(map) { const sha = randSha(); this.trees.set(sha, new Map(map)); return sha; }
  putBlob(text) { const sha = blobSha(text); this.blobs.set(sha, text); return sha; }
  commitFiles(branch, files, message, parentSha) {
    const base = parentSha ? new Map(this.trees.get(this.commits.get(parentSha).tree)) : new Map();
    for (const [p, t] of Object.entries(files)) {
      if (t === null) base.delete(p); else base.set(p, this.putBlob(t));
    }
    const tree = this.putTree(base);
    const sha = randSha();
    this.commits.set(sha, { tree, parents: parentSha ? [parentSha] : [], message });
    this.refs.set(branch, sha);
    return sha;
  }
  filesAt(branch) {
    const head = this.refs.get(branch);
    if (!head) return {};
    const out = {};
    for (const [p, s] of this.trees.get(this.commits.get(head).tree)) out[p] = this.blobs.get(s);
    return out;
  }
  isAncestor(anc, sha) {
    const seen = [sha];
    while (seen.length) {
      const s = seen.pop();
      if (s === anc) return true;
      seen.push(...(this.commits.get(s)?.parents || []));
    }
    return false;
  }
}

export class FakeGitHub {
  constructor() { this.repos = new Map(); this.login = 'philwatt'; this.beforeRefUpdate = null; }

  addRepo(full, { isPrivate = false, files = null } = {}) {
    const [owner, name] = full.split('/');
    const r = new Repo({ owner, name, isPrivate, files });
    this.repos.set(full, r);
    return r;
  }

  fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (!String(opts.headers?.Authorization || '').startsWith('Bearer ')) return this.res(401, { message: 'Bad credentials' });
    try {
      const [status, data] = this.route(method, decodeURIComponent(u.pathname), u.searchParams, body);
      return this.res(status, data);
    } catch (e) {
      return this.res(500, { message: e.message });
    }
  };

  res(status, data) {
    return {
      status, ok: status >= 200 && status < 300,
      text: async () => (data === undefined ? '' : JSON.stringify(data)),
    };
  }

  route(method, path, q, body) {
    if (path === '/user') return [200, { login: this.login }];
    const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    if (!m) return [404, { message: 'Not Found' }];
    const repo = this.repos.get(`${m[1]}/${m[2]}`);
    if (!repo) return [404, { message: 'Not Found' }];
    const rest = m[3] || '';
    repo.calls.push(`${method} ${rest}`);
    const empty = repo.refs.size === 0;

    if (rest === '' && method === 'GET') {
      return [200, { full_name: `${repo.owner}/${repo.name}`, private: repo.isPrivate, default_branch: repo.default_branch, permissions: { push: true } }];
    }
    let mm;
    if ((mm = /^\/git\/ref\/heads\/(.+)$/.exec(rest)) && method === 'GET') {
      if (empty) return [409, { message: 'Git Repository is empty.' }];
      const sha = repo.refs.get(mm[1]);
      return sha ? [200, { object: { sha } }] : [404, { message: 'Not Found' }];
    }
    if (rest === '/git/refs' && method === 'POST') {
      const b = body.ref.replace('refs/heads/', '');
      if (repo.refs.has(b)) return [422, { message: 'Reference already exists' }];
      repo.refs.set(b, body.sha);
      return [201, { ref: body.ref }];
    }
    if ((mm = /^\/git\/refs\/heads\/(.+)$/.exec(rest)) && method === 'PATCH') {
      if (this.beforeRefUpdate) { const f = this.beforeRefUpdate; this.beforeRefUpdate = null; f(repo); }
      const cur = repo.refs.get(mm[1]);
      if (!body.force && cur && !repo.isAncestor(cur, body.sha)) return [422, { message: 'Update is not a fast forward' }];
      repo.refs.set(mm[1], body.sha);
      return [200, { object: { sha: body.sha } }];
    }
    if ((mm = /^\/git\/commits\/(\w+)$/.exec(rest)) && method === 'GET') {
      const c = repo.commits.get(mm[1]);
      return c ? [200, { sha: mm[1], tree: { sha: c.tree } }] : [404, { message: 'Not Found' }];
    }
    if ((mm = /^\/git\/trees\/(\w+)$/.exec(rest)) && method === 'GET') {
      const t = repo.trees.get(mm[1]);
      if (!t) return [404, { message: 'Not Found' }];
      const dirs = new Set();
      const entries = [];
      for (const [p, s] of t) {
        const parts = p.split('/');
        for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
        entries.push({ path: p, type: 'blob', mode: '100644', sha: s });
      }
      for (const d of dirs) entries.push({ path: d, type: 'tree', mode: '040000', sha: randSha() });
      return [200, { sha: mm[1], tree: entries, truncated: false }];
    }
    if ((mm = /^\/git\/blobs\/(\w+)$/.exec(rest)) && method === 'GET') {
      const t = repo.blobs.get(mm[1]);
      if (t === undefined) return [404, { message: 'Not Found' }];
      const b64 = Buffer.from(t, 'utf8').toString('base64').replace(/(.{60})/g, '$1\n');
      return [200, { sha: mm[1], content: b64, encoding: 'base64' }];
    }
    if (rest === '/git/trees' && method === 'POST') {
      const base = new Map(repo.trees.get(body.base_tree));
      for (const e of body.tree) {
        if (e.sha === null) {
          if (!base.has(e.path)) throw new Error(`tree delete of missing path ${e.path}`);
          base.delete(e.path);
        } else if (e.content !== undefined) base.set(e.path, repo.putBlob(e.content));
        else base.set(e.path, e.sha);
      }
      return [201, { sha: repo.putTree(base) }];
    }
    if (rest === '/git/commits' && method === 'POST') {
      const sha = randSha();
      repo.commits.set(sha, { tree: body.tree, parents: body.parents, message: body.message });
      return [201, { sha }];
    }
    if ((mm = /^\/contents\/(.*)$/.exec(rest))) {
      const p = mm[1];
      if (method === 'GET') {
        const ref = q.get('ref') || repo.default_branch;
        if (empty || !repo.refs.has(ref)) return [404, { message: 'Not Found' }];
        const tree = repo.trees.get(repo.commits.get(repo.refs.get(ref)).tree);
        if (tree.has(p)) {
          const text = repo.blobs.get(tree.get(p));
          return [200, { type: 'file', path: p, name: p.split('/').pop(), sha: tree.get(p), content: Buffer.from(text).toString('base64'), encoding: 'base64' }];
        }
        const kids = [...tree.keys()].filter((k) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes('/'));
        if (!kids.length) return [404, { message: 'Not Found' }];
        return [200, kids.map((k) => ({ type: 'file', path: k, name: k.split('/').pop(), sha: tree.get(k) }))];
      }
      if (method === 'PUT') {
        const branch = body.branch || repo.default_branch;
        if (empty) {
          repo.commitFiles(branch, { [p]: Buffer.from(body.content, 'base64').toString('utf8') }, body.message, null);
          return [201, { content: { sha: repo.refs.get(branch) } }];
        }
        const head = repo.refs.get(branch);
        if (!head) return [404, { message: 'Branch not found' }];
        const tree = repo.trees.get(repo.commits.get(head).tree);
        if (tree.has(p) && body.sha !== tree.get(p)) return [409, { message: 'sha does not match' }];
        if (!tree.has(p) && body.sha) return [422, { message: 'sha given for new file' }];
        repo.commitFiles(branch, { [p]: Buffer.from(body.content, 'base64').toString('utf8') }, body.message, head);
        return [tree.has(p) ? 200 : 201, { content: { path: p } }];
      }
    }
    if (rest === '/pulls' && method === 'GET') {
      const head = q.get('head');
      const list = repo.pulls.filter((pr) => pr.state === q.get('state') && `${repo.owner}:${pr.head}` === head);
      return [200, list.map((pr) => this.prJson(repo, pr))];
    }
    if (rest === '/pulls' && method === 'POST') {
      if (!repo.refs.has(body.head)) return [422, { message: 'head branch missing' }];
      if (repo.pulls.some((pr) => pr.head === body.head && pr.state === 'open')) return [422, { message: 'A pull request already exists' }];
      const pr = { number: repo.pulls.length + 1, title: body.title, head: body.head, base: body.base, body: body.body, state: 'open', merged: false };
      repo.pulls.push(pr);
      return [201, this.prJson(repo, pr)];
    }
    if ((mm = /^\/pulls\/(\d+)\/files$/.exec(rest)) && method === 'GET') {
      const pr = repo.pulls[Number(mm[1]) - 1];
      const a = repo.filesAt(pr.base); const b = repo.filesAt(pr.head);
      const files = Object.keys(b).filter((k) => a[k] !== b[k]).map((k) => ({ filename: k, status: a[k] === undefined ? 'added' : 'modified' }));
      return [200, files];
    }
    if ((mm = /^\/pulls\/(\d+)$/.exec(rest)) && method === 'GET') {
      const pr = repo.pulls[Number(mm[1]) - 1];
      return pr ? [200, this.prJson(repo, pr)] : [404, { message: 'Not Found' }];
    }
    return [404, { message: `fake: no route ${method} ${rest}` }];
  }

  prJson(repo, pr) {
    return {
      number: pr.number, state: pr.state, title: pr.title, body: pr.body,
      merged_at: pr.merged ? '2026-12-24T00:00:00Z' : null,
      html_url: `https://github.com/${repo.owner}/${repo.name}/pull/${pr.number}`,
      head: { ref: pr.head }, base: { ref: pr.base },
    };
  }

  // Simulates Phil pressing Merge on GitHub (branch left in place, as in his repo settings).
  merge(full, number) {
    const repo = this.repos.get(full);
    const pr = repo.pulls[number - 1];
    const files = repo.filesAt(pr.head);
    const baseFiles = repo.filesAt(pr.base);
    const changes = {};
    for (const [k, v] of Object.entries(files)) if (baseFiles[k] !== v) changes[k] = v;
    repo.commitFiles(pr.base, changes, `Merge pull request #${number}`, repo.refs.get(pr.base));
    pr.state = 'closed';
    pr.merged = true;
  }
}

export { blobSha };
