import { IdbStore, requestPersistence } from './store.js';
import { GitHub, splitRepo } from './github.js';
import { syncNotes } from './sync.js';
import { sendToBlog, prStatus } from './publish.js';
import { renderMarkdown } from './markdown.js';
import { newId, localDate, notesPathFor, postFromBlogFile, wordCount, blogMarkdown } from './post.js';

const DEFAULTS = {
  blogRepo: 'philwatt/youwontgetit',
  baseBranch: 'main',
  postsDir: 'content/posts',
  notesRepo: '',
  token: '',
};

export function createApp({ root, store = new IdbStore(), fetchImpl, confirmFn, alertFn } = {}) {
  const ask = confirmFn || ((m) => window.confirm(m));
  const tell = alertFn || ((m) => window.alert(m));
  const state = {
    view: 'thoughts',
    editingId: null,
    selected: new Set(),
    preview: false,
    syncing: false,
    syncMsg: '',
    settings: { ...DEFAULTS },
  };
  let syncTimer = null;
  let saveTimer = null;

  // ---------- helpers ----------
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const nowIso = () => new Date().toISOString();
  const fmtDate = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  };
  const gh = () => new GitHub(state.settings.token, { fetchImpl });
  const syncEnabled = () => !!(state.settings.token && state.settings.notesRepo);

  async function loadSettings() {
    for (const k of Object.keys(DEFAULTS)) {
      state.settings[k] = await store.getSetting(k, DEFAULTS[k]);
    }
    state.lastSync = await store.getSetting('lastSync', null);
  }

  async function items(kind) {
    return (await store.all())
      .filter((i) => i.kind === kind && !i.deleted)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  async function save(item) {
    item.updatedAt = nowIso();
    item.dirty = true;
    item.notesPath = item.notesPath || notesPathFor(item);
    await store.put(item);
    scheduleSync();
    return item;
  }

  async function remove(item) {
    if (item.remoteSha) await store.put({ ...item, deleted: true, dirty: true, updatedAt: nowIso() });
    else await store.delete(item.id);
    scheduleSync();
  }

  function scheduleSync(delay = 4000) {
    if (!syncEnabled()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => runSync(), delay);
  }

  async function runSync({ quiet = true } = {}) {
    if (!syncEnabled() || state.syncing) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      state.syncMsg = 'Offline. Saved on this device.';
      renderStatus();
      return;
    }
    state.syncing = true;
    state.syncMsg = 'Syncing…';
    renderStatus();
    try {
      const s = await syncNotes({ gh: gh(), notesRepo: state.settings.notesRepo, store });
      state.lastSync = nowIso();
      await store.setSetting('lastSync', state.lastSync);
      state.syncMsg = s.conflicts ? `Synced. ${s.conflicts} conflict copy kept.` : 'Synced';
      if (s.pulled || s.deleted || s.conflicts) {
        // don't redraw over the text the user is typing in the editor
        if (state.view !== 'editor') await render();
      }
    } catch (e) {
      state.syncMsg = `Sync failed: ${e.message}`;
      if (!quiet) tell(state.syncMsg);
    } finally {
      state.syncing = false;
      renderStatus();
    }
  }

  // ---------- layout ----------
  function renderStatus() {
    const el = root.querySelector('#status');
    if (!el) return;
    let txt = state.syncMsg;
    if (!txt) txt = syncEnabled() ? (state.lastSync ? `Synced ${fmtDate(state.lastSync)}` : 'Not synced yet') : 'On this device only';
    el.textContent = txt;
  }

  function nav() {
    const tab = (id, label) => h('button', {
      class: `tab${state.view === id || (id === 'posts' && state.view === 'editor') ? ' active' : ''}`,
      onclick: () => go(id),
    }, label);
    return h('header', { class: 'top' },
      h('div', { class: 'tabs' }, tab('thoughts', 'Thoughts'), tab('posts', 'Posts'), tab('settings', 'Settings')),
      h('button', { class: 'status', id: 'status', title: 'Sync now', onclick: () => runSync({ quiet: false }) }, ''),
    );
  }

  async function go(view, editingId = null) {
    if (state.view === 'editor') await flushEditor();
    state.view = view;
    state.editingId = editingId;
    state.preview = false;
    await render();
    window.scrollTo?.(0, 0);
  }

  async function render() {
    let main;
    if (state.view === 'thoughts') main = await thoughtsView();
    else if (state.view === 'posts') main = await postsView();
    else if (state.view === 'editor') main = await editorView();
    else main = await settingsView();
    root.replaceChildren(nav(), h('main', { class: `view view-${state.view}` }, main));
    renderStatus();
    const focus = root.querySelector('[data-autofocus]');
    if (focus && !('ontouchstart' in window)) focus.focus();
  }

  // ---------- thoughts ----------
  async function thoughtsView() {
    const box = h('textarea', {
      id: 'capture', rows: 4, placeholder: 'What\'s on your mind?', 'data-autofocus': true,
      onkeydown: (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add(); } },
    });
    async function add() {
      const text = box.value.trim();
      if (!text) return;
      const t = { id: newId(), kind: 'thought', text, createdAt: nowIso(), usedIn: [] };
      await save(t);
      box.value = '';
      await render();
      root.querySelector('#capture')?.focus();
    }
    const list = await items('thought');
    const posts = await items('post');
    const postTitle = (id) => posts.find((p) => p.id === id)?.title || 'a post';

    const cards = list.map((t) => {
      const checked = state.selected.has(t.id);
      const textEl = h('div', { class: 'thought-text' }, t.text);
      const card = h('article', { class: `card thought${checked ? ' selected' : ''}`, 'data-id': t.id },
        h('label', { class: 'pick' },
          h('input', {
            type: 'checkbox', checked, 'aria-label': 'Select thought',
            onchange: (e) => { if (e.target.checked) state.selected.add(t.id); else state.selected.delete(t.id); render(); },
          })),
        h('div', { class: 'thought-body' },
          textEl,
          h('div', { class: 'meta' },
            fmtDate(t.createdAt),
            (t.usedIn || []).length ? h('span', { class: 'pill' }, `in ${postTitle(t.usedIn[t.usedIn.length - 1])}`) : null),
          h('div', { class: 'row-actions' },
            h('button', { class: 'link', onclick: () => editThought(card, t) }, 'Edit'),
            h('button', { class: 'link danger', onclick: async () => { if (ask('Delete this thought?')) { state.selected.delete(t.id); await remove(t); render(); } } }, 'Delete'))));
      return card;
    });

    const sel = [...state.selected].filter((id) => list.some((t) => t.id === id));
    const bar = sel.length ? h('div', { class: 'selbar' },
      h('span', {}, `${sel.length} selected`),
      h('button', { class: 'link', onclick: () => { state.selected.clear(); render(); } }, 'Clear'),
      h('button', { class: 'primary', id: 'start-post', onclick: () => startPostFrom(sel) }, 'Start a post')) : null;

    return h('section', {},
      h('div', { class: 'capture' }, box,
        h('div', { class: 'capture-actions' },
          h('span', { class: 'hint' }, '⌘↩ to save'),
          h('button', { class: 'primary', id: 'save-thought', onclick: add }, 'Save thought'))),
      bar,
      cards.length ? h('div', { class: 'list' }, cards)
        : h('p', { class: 'empty' }, 'No thoughts yet. Jot one down above.'));
  }

  function editThought(card, t) {
    const ta = h('textarea', { rows: 4, value: t.text });
    const done = async () => {
      const text = ta.value.trim();
      if (text && text !== t.text) { t.text = text; await save(t); }
      render();
    };
    const body = card.querySelector('.thought-body');
    body.replaceChildren(ta, h('div', { class: 'row-actions' },
      h('button', { class: 'primary small', onclick: done }, 'Done'),
      h('button', { class: 'link', onclick: () => render() }, 'Cancel')));
    ta.focus();
  }

  async function startPostFrom(ids) {
    const all = await items('thought');
    const chosen = all.filter((t) => ids.includes(t.id))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const first = chosen[0]?.text.split('\n')[0] || '';
    const post = newPost({
      title: first.length <= 70 ? first.replace(/[.!?]+$/, '') : '',
      body: chosen.map((t) => t.text).join('\n\n'),
    });
    await save(post);
    for (const t of chosen) {
      t.usedIn = [...new Set([...(t.usedIn || []), post.id])];
      await save(t);
    }
    state.selected.clear();
    await go('editor', post.id);
  }

  function newPost(fields = {}) {
    return {
      id: newId(), kind: 'post', title: '', body: '', description: '',
      date: localDate(), publish: true, extraFields: [], extraLines: [],
      blogPath: null, branch: null, pendingPath: null, prNumber: null, prUrl: null, prState: null,
      createdAt: nowIso(), ...fields,
    };
  }

  // ---------- posts ----------
  async function postsView() {
    const list = await items('post');
    const status = (p) => {
      if (p.prNumber) return `PR #${p.prNumber} ${p.prState || 'open'}`;
      if (p.blogPath) return 'Edit of a published post';
      return 'Not sent';
    };
    const rows = list.map((p) => h('button', { class: 'card post-row', onclick: () => go('editor', p.id) },
      h('div', { class: 'post-title' }, p.title || 'Untitled'),
      h('div', { class: 'meta' }, `${wordCount(p.body)} words · ${fmtDate(p.updatedAt)} · `,
        h('span', { class: `pill ${p.prState || ''}` }, status(p)))));

    const pickerHost = h('div', { id: 'blog-picker' });
    return h('section', {},
      h('div', { class: 'toolbar-row' },
        h('button', { class: 'primary', id: 'new-post', onclick: async () => { const p = newPost(); await save(p); go('editor', p.id); } }, 'New post'),
        h('button', { onclick: () => openFromBlog(pickerHost) }, 'Edit a published post'),
        list.some((p) => p.prNumber) ? h('button', { class: 'link', onclick: refreshPrStates }, 'Check PRs') : null),
      pickerHost,
      rows.length ? h('div', { class: 'list' }, rows) : h('p', { class: 'empty' }, 'No drafts yet. Start one here, or from your thoughts.'));
  }

  async function refreshPrStates() {
    try {
      for (const p of await items('post')) {
        if (!p.prNumber) continue;
        const st = await prStatus(gh(), state.settings.blogRepo, p.prNumber);
        if (st === 'merged') {
          // the file is now on the blog; later edits update it in place
          Object.assign(p, { blogPath: p.pendingPath || p.blogPath, branch: null, pendingPath: null, prNumber: null, prUrl: null, prState: 'merged' });
          await save(p);
        } else if (st !== p.prState) {
          p.prState = st;
          await save(p);
        }
      }
      render();
    } catch (e) { tell(e.message); }
  }

  async function openFromBlog(host) {
    host.replaceChildren(h('p', { class: 'hint' }, 'Loading posts…'));
    try {
      const { owner, repo } = splitRepo(state.settings.blogRepo);
      const files = (await gh().listDir(owner, repo, state.settings.postsDir, state.settings.baseBranch))
        .filter((f) => f.type === 'file' && f.name.endsWith('.md'));
      host.replaceChildren(h('div', { class: 'card picker' },
        h('div', { class: 'meta' }, 'Pick a post to edit. Your changes go back as a pull request.'),
        ...files.map((f) => h('button', {
          class: 'link block',
          onclick: async () => {
            const file = await gh().getFile(owner, repo, f.path, state.settings.baseBranch);
            const p = newPost(postFromBlogFile(file.text, f.path));
            await save(p);
            go('editor', p.id);
          },
        }, f.name)),
        h('button', { class: 'link', onclick: () => host.replaceChildren() }, 'Close')));
    } catch (e) {
      host.replaceChildren(h('p', { class: 'error' }, e.message));
    }
  }

  // ---------- editor ----------
  let editorRefs = null;

  async function flushEditor({ keep = false } = {}) {
    clearTimeout(saveTimer);
    if (!editorRefs) return;
    const { post, read } = editorRefs;
    const next = read();
    const changed = Object.keys(next).some((k) => next[k] !== post[k]);
    if (changed) { Object.assign(post, next); await save(post); }
    if (!keep) editorRefs = null;
  }

  async function editorView() {
    const post = await store.get(state.editingId);
    if (!post || post.deleted) { state.view = 'posts'; return postsView(); }

    const title = h('input', { id: 'title', class: 'title-input', placeholder: 'Title', value: post.title, 'data-autofocus': !post.title });
    const body = h('textarea', { id: 'body', class: 'body-input', placeholder: 'Write in Markdown…', value: post.body });
    const date = h('input', { id: 'date', type: 'date', value: post.date });
    const desc = h('input', { id: 'description', placeholder: 'Optional one-line summary', value: post.description || '' });
    const publish = h('input', { id: 'publish', type: 'checkbox', checked: post.publish });
    const words = h('span', { class: 'hint', id: 'words' }, `${wordCount(post.body)} words`);
    const saved = h('span', { class: 'hint', id: 'saved' }, 'Saved');
    const preview = h('div', { class: 'preview', id: 'preview', hidden: !state.preview });

    const read = () => ({
      title: title.value.trim() ? title.value : '',
      body: body.value,
      date: date.value || localDate(),
      description: desc.value,
      publish: publish.checked,
    });
    editorRefs = { post, read };

    const onEdit = () => {
      words.textContent = `${wordCount(body.value)} words`;
      saved.textContent = 'Editing…';
      clearTimeout(saveTimer);
      saveTimer = setTimeout(async () => {
        Object.assign(post, read());
        await save(post);
        saved.textContent = 'Saved';
      }, 800);
    };
    for (const el of [title, body, date, desc]) el.addEventListener('input', onEdit);
    publish.addEventListener('change', onEdit);
    body.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); wrap('**', '**'); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); wrap('_', '_'); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); flushNow(); }
    });

    async function flushNow() {
      clearTimeout(saveTimer);
      Object.assign(post, read());
      await save(post);
      saved.textContent = 'Saved';
    }

    function wrap(before, after = '', placeholder = 'text') {
      const s = body.selectionStart, e = body.selectionEnd;
      const sel = body.value.slice(s, e) || placeholder;
      body.setRangeText(before + sel + after, s, e, 'end');
      body.selectionStart = s + before.length;
      body.selectionEnd = s + before.length + sel.length;
      body.focus();
      onEdit();
    }
    function prefixLines(prefix) {
      const s = body.selectionStart, e = body.selectionEnd;
      const start = body.value.lastIndexOf('\n', s - 1) + 1;
      const block = body.value.slice(start, e);
      body.setRangeText(block.split('\n').map((l) => prefix + l).join('\n'), start, e, 'end');
      body.focus();
      onEdit();
    }
    function link() {
      const url = window.prompt('Link address (https://…)');
      if (url) wrap('[', `](${url})`, 'link text');
    }

    const previewBtn = h('button', {
      class: 'small', id: 'toggle-preview', onclick: () => {
        state.preview = !state.preview;
        preview.hidden = !state.preview;
        body.hidden = state.preview;
        previewBtn.textContent = state.preview ? 'Write' : 'Preview';
        if (state.preview) preview.innerHTML = renderMarkdown(body.value);
      },
    }, state.preview ? 'Write' : 'Preview');
    body.hidden = state.preview;
    if (state.preview) preview.innerHTML = renderMarkdown(post.body);

    const thoughtPicker = h('div', { id: 'thought-picker' });
    async function insertThought() {
      if (thoughtPicker.childElementCount) { thoughtPicker.replaceChildren(); return; }
      const list = await items('thought');
      thoughtPicker.replaceChildren(h('div', { class: 'card picker' },
        list.length ? list.slice(0, 50).map((t) => h('button', {
          class: 'link block left',
          onclick: async () => {
            const at = body.selectionStart ?? body.value.length;
            const pad = at > 0 && body.value[at - 1] !== '\n' ? '\n\n' : '';
            body.setRangeText(`${pad}${t.text}\n\n`, at, at, 'end');
            t.usedIn = [...new Set([...(t.usedIn || []), post.id])];
            await save(t);
            thoughtPicker.replaceChildren();
            onEdit();
          },
        }, t.text.length > 120 ? `${t.text.slice(0, 120)}…` : t.text)) : h('p', { class: 'hint' }, 'No thoughts saved yet.')));
    }

    const sendInfo = h('div', { id: 'send-info', class: 'meta' },
      post.prUrl ? h('span', {}, 'In review: ', h('a', { href: post.prUrl, target: '_blank', rel: 'noopener' }, `pull request #${post.prNumber}`)) : null,
      post.blogPath && !post.prUrl ? `Edits ${post.blogPath}` : null);

    async function send() {
      await flushNow();
      if (!post.title.trim()) { tell('Give the post a title first.'); title.focus(); return; }
      if (!state.settings.token) { tell('Add your GitHub token in Settings first.'); return; }
      const what = post.prNumber ? `Update pull request #${post.prNumber}` : `Open a pull request on ${state.settings.blogRepo}`;
      const effect = post.publish ? 'It goes live only when you merge it.' : 'It is marked as a draft, so it stays hidden even after merging.';
      if (!ask(`${what} for "${post.title}"?\n\n${effect}`)) return;
      const btn = root.querySelector('#send');
      btn.disabled = true; btn.textContent = 'Sending…';
      try {
        const res = await sendToBlog({
          gh: gh(), blogRepo: state.settings.blogRepo, baseBranch: state.settings.baseBranch,
          postsDir: state.settings.postsDir, post,
        });
        Object.assign(post, { branch: res.branch, pendingPath: res.path, prNumber: res.prNumber, prUrl: res.prUrl, prState: 'open' });
        await save(post);
        await render();
        tell(res.unchanged ? `No changes since the last send. Pull request #${res.prNumber} is up to date.`
          : `Sent. Pull request #${res.prNumber} is ready for you to review and merge.`);
      } catch (e) {
        tell(e.message);
        btn.disabled = false; btn.textContent = 'Send to blog';
      }
    }

    const tb = (label, fn, aria) => h('button', { class: 'tool', type: 'button', onclick: fn, 'aria-label': aria || label }, label);

    return h('section', { class: 'editor' },
      h('div', { class: 'toolbar-row' },
        h('button', { class: 'link', onclick: () => go('posts') }, '‹ Posts'),
        h('span', { class: 'spacer' }),
        saved, words),
      title,
      h('div', { class: 'toolbar' },
        tb('B', () => wrap('**', '**'), 'Bold'),
        tb('I', () => wrap('_', '_'), 'Italic'),
        tb('H', () => prefixLines('## '), 'Heading'),
        tb('❝', () => prefixLines('> '), 'Quote'),
        tb('•', () => prefixLines('- '), 'List'),
        tb('Link', link),
        tb('Thought', insertThought, 'Insert a thought'),
        h('span', { class: 'spacer' }),
        previewBtn),
      thoughtPicker,
      body,
      preview,
      h('details', { class: 'card details' },
        h('summary', {}, 'Post details'),
        h('label', {}, 'Date', date),
        h('label', {}, 'Description', desc),
        h('label', { class: 'check' }, publish, ' Publish when the pull request is merged'),
        h('div', { class: 'meta' }, 'Front matter preview:'),
        h('pre', { class: 'fm' }, blogMarkdown({ ...post, body: '' }).trim())),
      sendInfo,
      h('div', { class: 'toolbar-row bottom' },
        h('button', {
          class: 'link danger', onclick: async () => {
            if (!ask('Delete this draft from the app? Anything already sent to GitHub stays there.')) return;
            editorRefs = null; await remove(post); go('posts');
          },
        }, 'Delete draft'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'primary', id: 'send', onclick: send }, post.prNumber ? 'Update pull request' : 'Send to blog')));
  }

  // ---------- settings ----------
  async function settingsView() {
    const s = state.settings;
    const field = (id, label, attrs = {}, help) => h('label', {}, label,
      h('input', { id, value: s[id], autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', ...attrs }),
      help ? h('span', { class: 'hint' }, help) : null);
    const out = h('p', { class: 'meta', id: 'settings-out' });

    async function saveSettings() {
      for (const k of Object.keys(DEFAULTS)) {
        const el = root.querySelector(`#${k}`);
        if (el) { s[k] = el.value.trim(); await store.setSetting(k, s[k]); }
      }
      state.syncMsg = '';
      out.textContent = 'Saved.';
      renderStatus();
    }
    async function test() {
      await saveSettings();
      out.textContent = 'Checking…';
      try {
        const g = gh();
        const u = await g.user();
        const { owner, repo } = splitRepo(s.blogRepo);
        const info = await g.repo(owner, repo);
        const lines = [`Signed in as ${u.login}.`, `Blog repo ${info.full_name} found${info.permissions && !info.permissions.push ? ', but this token cannot write to it' : ''}.`];
        if (s.notesRepo) {
          const n = splitRepo(s.notesRepo);
          const ni = await g.repo(n.owner, n.repo);
          lines.push(ni.private ? `Notes repo ${ni.full_name} is private. Good.` : `Notes repo ${ni.full_name} is PUBLIC. Sync will refuse to use it.`);
        } else {
          lines.push('No notes repo set, so thoughts and drafts stay on this device.');
        }
        out.textContent = lines.join(' ');
      } catch (e) {
        out.textContent = e.message;
      }
    }
    function exportAll() {
      store.all().then((all) => {
        const data = JSON.stringify(all.filter((i) => !i.deleted), null, 2);
        const a = h('a', { href: URL.createObjectURL(new Blob([data], { type: 'application/json' })), download: `writer-backup-${localDate()}.json` });
        document.body.append(a); a.click(); a.remove();
      });
    }

    return h('section', { class: 'settings' },
      h('div', { class: 'card' },
        h('h2', {}, 'GitHub'),
        field('token', 'Access token', { type: 'password', placeholder: 'github_pat_…' },
          'A fine-grained token limited to your blog and notes repos. Stored only on this device.'),
        field('blogRepo', 'Blog repo', {}, 'Posts go here as pull requests. Nothing is pushed to main.'),
        field('baseBranch', 'Blog branch'),
        field('postsDir', 'Posts folder'),
        field('notesRepo', 'Notes repo (private, optional)', { placeholder: 'philwatt/youwontgetit-notes' },
          'Syncs thoughts and drafts between your iPhone and Mac as Markdown files. Leave empty to keep them on this device.'),
        h('div', { class: 'toolbar-row' },
          h('button', { class: 'primary', id: 'save-settings', onclick: saveSettings }, 'Save'),
          h('button', { id: 'test-settings', onclick: test }, 'Test connection'),
          h('button', { onclick: async () => { await saveSettings(); runSync({ quiet: false }); } }, 'Sync now')),
        out),
      h('div', { class: 'card' },
        h('h2', {}, 'Backup'),
        h('p', { class: 'meta' }, 'Download everything on this device as one file.'),
        h('button', { onclick: exportAll }, 'Export backup')));
  }

  // ---------- start ----------
  async function start() {
    await loadSettings();
    await render();
    requestPersistence();
    if (syncEnabled()) runSync();
    window.addEventListener('online', () => scheduleSync(500));
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState === 'hidden') {
        await flushEditor({ keep: true });
        if (syncEnabled()) runSync();
      } else scheduleSync(500);
    });
  }

  return { start, state, render, runSync, go, store };
}
