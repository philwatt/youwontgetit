// Minimal GitHub REST client. Talks only to api.github.com.

export class GitHubError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export function b64encodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function b64decodeUtf8(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// Git's own blob id, so we can tell whether a file changed without downloading it.
export async function gitBlobSha(content) {
  const body = new TextEncoder().encode(content);
  const header = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(header.length + body.length);
  all.set(header, 0);
  all.set(body, header.length);
  const digest = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function splitRepo(full) {
  const m = /^\s*([\w.-]+)\/([\w.-]+)\s*$/.exec(full || '');
  if (!m) throw new Error(`"${full}" is not in owner/name form`);
  return { owner: m[1], repo: m[2] };
}

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

export class GitHub {
  constructor(token, { fetchImpl, base = 'https://api.github.com' } = {}) {
    if (!token) throw new Error('No GitHub token set. Add one in Settings.');
    this.token = token;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.base = base;
  }

  async request(method, path, body) {
    const res = await this.fetch(this.base + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (res.status === 204) return null;
    let data = null;
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      const msg = (data && data.message) || `HTTP ${res.status}`;
      throw new GitHubError(res.status, `GitHub: ${msg} (${method} ${path.split('?')[0]})`, data);
    }
    return data;
  }

  user() { return this.request('GET', '/user'); }
  repo(o, r) { return this.request('GET', `/repos/${o}/${r}`); }

  async getRef(o, r, branch) {
    try {
      const d = await this.request('GET', `/repos/${o}/${r}/git/ref/heads/${encPath(branch)}`);
      return d.object.sha;
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
  createRef(o, r, branch, sha) {
    return this.request('POST', `/repos/${o}/${r}/git/refs`, { ref: `refs/heads/${branch}`, sha });
  }
  updateRef(o, r, branch, sha) {
    return this.request('PATCH', `/repos/${o}/${r}/git/refs/heads/${encPath(branch)}`, { sha, force: false });
  }
  getCommit(o, r, sha) { return this.request('GET', `/repos/${o}/${r}/git/commits/${sha}`); }
  getTree(o, r, sha) { return this.request('GET', `/repos/${o}/${r}/git/trees/${sha}?recursive=1`); }
  async getBlobText(o, r, sha) {
    const d = await this.request('GET', `/repos/${o}/${r}/git/blobs/${sha}`);
    return b64decodeUtf8(d.content);
  }
  createTree(o, r, baseTree, entries) {
    return this.request('POST', `/repos/${o}/${r}/git/trees`, { base_tree: baseTree, tree: entries });
  }
  createCommit(o, r, message, tree, parents) {
    return this.request('POST', `/repos/${o}/${r}/git/commits`, { message, tree, parents });
  }

  async getFile(o, r, path, ref) {
    try {
      const d = await this.request('GET', `/repos/${o}/${r}/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`);
      if (Array.isArray(d)) throw new Error(`${path} is a folder`);
      const text = d.content ? b64decodeUtf8(d.content) : await this.getBlobText(o, r, d.sha);
      return { sha: d.sha, text };
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }
  async listDir(o, r, path, ref) {
    try {
      const d = await this.request('GET', `/repos/${o}/${r}/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`);
      return Array.isArray(d) ? d : [];
    } catch (e) {
      if (e.status === 404) return [];
      throw e;
    }
  }
  putFile(o, r, path, { message, text, branch, sha }) {
    return this.request('PUT', `/repos/${o}/${r}/contents/${encPath(path)}`, {
      message, content: b64encodeUtf8(text), branch, ...(sha ? { sha } : {}),
    });
  }
  async findOpenPr(o, r, branch) {
    const list = await this.request('GET', `/repos/${o}/${r}/pulls?state=open&head=${encodeURIComponent(`${o}:${branch}`)}`);
    return list && list.length ? list[0] : null;
  }
  listPrFiles(o, r, n) { return this.request('GET', `/repos/${o}/${r}/pulls/${n}/files?per_page=100`); }
  getPr(o, r, n) { return this.request('GET', `/repos/${o}/${r}/pulls/${n}`); }
  createPr(o, r, { title, head, base, body }) {
    return this.request('POST', `/repos/${o}/${r}/pulls`, { title, head, base, body });
  }
}
