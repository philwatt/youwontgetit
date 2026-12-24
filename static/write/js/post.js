// Post and thought <-> Markdown file conversion.
// Matches the blog's Hugo front matter: YAML between --- lines, with
// title (quoted), date (YYYY-MM-DD) and draft (true/false).

const WRITER_PREFIX = 'writer_';

export function slugify(title) {
  const s = String(title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return s || 'untitled';
}

export function localDate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function newId(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const rand = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `${stamp}-${rand}`;
}

export function yamlString(s) {
  return '"' + String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ') + '"';
}

function unquote(v) {
  const t = v.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) {
    return t.slice(1, -1).replace(/''/g, "'");
  }
  if (t === 'true') return true;
  if (t === 'false') return false;
  return t;
}

// Returns { fields: Map<key, value>, blocks: [{ key, lines }], extra: [lines not under a key], body }.
// blocks keep the original text of every key (and its indented continuation lines) so
// keys the app doesn't edit can be written back exactly as they were.
export function parseFrontMatter(text) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const fields = new Map();
  const blocks = [];
  const extra = [];
  if (!src.startsWith('---\n')) {
    return { fields, blocks, extra, body: src.replace(/^\n+/, '') };
  }
  const end = src.indexOf('\n---', 3);
  if (end === -1) return { fields, blocks, extra, body: src };
  const head = src.slice(4, end);
  let rest = src.slice(end + 4);
  rest = rest.replace(/^[^\n]*\n?/, ''); // remainder of the closing --- line
  let current = null;
  for (const line of head.split('\n')) {
    if (!line.trim()) continue;
    const m = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (m) {
      fields.set(m[1], unquote(m[2]));
      current = { key: m[1], lines: [line] };
      blocks.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      extra.push(line);
    }
  }
  return { fields, blocks, extra, body: rest.replace(/^\n+/, '') };
}

const KNOWN_POST_KEYS = new Set(['title', 'date', 'draft', 'description']);

function valueToYaml(v) {
  if (v === true || v === false) return String(v);
  if (v === null || v === undefined) return '""';
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}([T ][0-9:.+\-Z]*)?$/.test(s)) return s;
  return yamlString(s);
}

// Build the Markdown file for the blog. `post` fields:
// title, date, publish (bool), description, extraFields ([[k, v]]), extraLines, body
export function blogMarkdown(post) {
  const lines = ['---'];
  lines.push(`title: ${yamlString(post.title || 'Untitled')}`);
  lines.push(`date: ${post.date || localDate()}`);
  lines.push(`draft: ${post.publish ? 'false' : 'true'}`);
  if (post.description && post.description.trim()) {
    lines.push(`description: ${yamlString(post.description.trim())}`);
  }
  for (const [k, v] of post.extraFields || []) {
    if (KNOWN_POST_KEYS.has(k) || k.startsWith(WRITER_PREFIX)) continue;
    lines.push(`${k}: ${valueToYaml(v)}`);
  }
  for (const l of post.extraLines || []) lines.push(l);
  lines.push('---', '');
  const body = String(post.body || '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  return lines.join('\n') + '\n' + body + '\n';
}

// Turn an existing blog file into post fields (for editing a published post).
export function postFromBlogFile(text, path) {
  const { fields, blocks, extra, body } = parseFrontMatter(text);
  const extraLines = [...extra];
  for (const b of blocks) {
    if (!KNOWN_POST_KEYS.has(b.key) && !b.key.startsWith(WRITER_PREFIX)) extraLines.push(...b.lines);
  }
  const draft = fields.get('draft');
  return {
    title: String(fields.get('title') ?? ''),
    date: String(fields.get('date') ?? localDate()),
    publish: draft === undefined ? true : draft !== true,
    description: String(fields.get('description') ?? ''),
    extraFields: [],
    extraLines,
    body,
    blogPath: path || null,
  };
}

// ---------- Notes repo files (private sync of thoughts and drafts) ----------

export function thoughtFile(t) {
  return [
    '---',
    `${WRITER_PREFIX}kind: thought`,
    `${WRITER_PREFIX}id: ${yamlString(t.id)}`,
    `created: ${yamlString(t.createdAt)}`,
    `updated: ${yamlString(t.updatedAt)}`,
    `used_in: ${yamlString((t.usedIn || []).join(','))}`,
    '---',
    '',
  ].join('\n') + String(t.text || '').replace(/\s+$/, '') + '\n';
}

export function draftFile(p) {
  const meta = [
    ['kind', 'post'],
    ['id', p.id],
    ['created', p.createdAt],
    ['updated', p.updatedAt],
    ['blog_path', p.blogPath || ''],
    ['branch', p.branch || ''],
    ['pending_path', p.pendingPath || ''],
    ['pr', p.prNumber ? String(p.prNumber) : ''],
    ['pr_url', p.prUrl || ''],
  ].map(([k, v]) => `${WRITER_PREFIX}${k}: ${yamlString(v)}`);
  const md = blogMarkdown(p);
  // insert writer meta before the closing --- of the front matter
  const close = md.indexOf('\n---\n', 3);
  return md.slice(0, close) + '\n' + meta.join('\n') + md.slice(close);
}

export function parseNotesFile(text) {
  const { fields, body } = parseFrontMatter(text);
  const kind = fields.get(WRITER_PREFIX + 'kind');
  const w = (k) => {
    const v = fields.get(WRITER_PREFIX + k);
    return v === undefined || v === '' ? null : String(v);
  };
  if (kind === 'thought') {
    const used = String(fields.get('used_in') ?? '');
    return {
      kind: 'thought',
      id: w('id'),
      text: body.replace(/\s+$/, ''),
      createdAt: String(fields.get('created') ?? ''),
      updatedAt: String(fields.get('updated') ?? ''),
      usedIn: used ? used.split(',').filter(Boolean) : [],
    };
  }
  if (kind === 'post') {
    const p = postFromBlogFile(text, null);
    return {
      ...p,
      kind: 'post',
      id: w('id'),
      createdAt: w('created') || '',
      updatedAt: w('updated') || '',
      blogPath: w('blog_path'),
      branch: w('branch'),
      pendingPath: w('pending_path'),
      prNumber: w('pr') ? Number(w('pr')) : null,
      prUrl: w('pr_url'),
    };
  }
  return null;
}

export function notesPathFor(item) {
  return item.kind === 'thought' ? `thoughts/${item.id}.md` : `drafts/${item.id}.md`;
}

export function notesContentFor(item) {
  return item.kind === 'thought' ? thoughtFile(item) : draftFile(item);
}

export function wordCount(s) {
  const m = String(s || '').match(/[\p{L}\p{N}'\u2019-]+/gu);
  return m ? m.length : 0;
}
