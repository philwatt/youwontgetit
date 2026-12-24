// Sends a post to the blog repo as a pull request. Never writes to the base branch.
import { splitRepo } from './github.js';
import { blogMarkdown, slugify } from './post.js';

export function branchFor(post) {
  return `writer/${slugify(post.title)}-${String(post.id).slice(-4)}`;
}

// Picks content/posts/<slug>.md, adding -2, -3... if another post already uses the name.
async function choosePath(gh, o, r, base, postsDir, post) {
  if (post.blogPath) return post.blogPath;
  const dir = postsDir.replace(/\/+$/, '');
  const existing = new Set((await gh.listDir(o, r, dir, base)).map((f) => f.name));
  const slug = slugify(post.title);
  let name = `${slug}.md`;
  for (let n = 2; existing.has(name); n++) name = `${slug}-${n}.md`;
  return `${dir}/${name}`;
}

export async function sendToBlog({ gh, blogRepo, baseBranch = 'main', postsDir = 'content/posts', post }) {
  const { owner: o, repo: r } = splitRepo(blogRepo);
  if (!post.title || !post.title.trim()) throw new Error('Give the post a title first.');

  const baseSha = await gh.getRef(o, r, baseBranch);
  if (!baseSha) throw new Error(`Branch ${baseBranch} not found in ${blogRepo}.`);

  // Reuse the post's branch while its PR is open; start a fresh one otherwise.
  let branch = post.branch || branchFor(post);
  if (branch === baseBranch) throw new Error('Refusing to write to the main branch.');
  let path = post.pendingPath || null;
  let branchSha = await gh.getRef(o, r, branch);
  let openPr = branchSha ? await gh.findOpenPr(o, r, branch) : null;
  if (branchSha && !openPr) {
    // old branch whose PR was merged or closed: use a new branch name
    branch = `${branchFor(post)}-${Date.now().toString(36).slice(-4)}`;
    branchSha = null;
    path = null;
  }
  if (!branchSha) {
    await gh.createRef(o, r, branch, baseSha);
  }
  if (!path && openPr) {
    const files = await gh.listPrFiles(o, r, openPr.number);
    const md = files.find((f) => f.filename.endsWith('.md') && f.status !== 'removed');
    if (md) path = md.filename;
  }
  if (!path) path = await choosePath(gh, o, r, baseBranch, postsDir, post);

  const text = blogMarkdown(post);
  const current = await gh.getFile(o, r, path, branch);
  if (current && current.text === text && openPr) {
    return { branch, path, prNumber: openPr.number, prUrl: openPr.html_url, unchanged: true };
  }
  const verb = post.blogPath ? 'Update' : 'Add';
  await gh.putFile(o, r, path, {
    message: `${verb} post: ${post.title}`,
    text,
    branch,
    sha: current ? current.sha : undefined,
  });

  if (!openPr) {
    const publishLine = post.publish
      ? 'Merging this publishes the post on the blog.'
      : 'The post is marked `draft: true`, so merging it will not show it on the blog yet.';
    openPr = await gh.createPr(o, r, {
      title: `${verb} post: ${post.title}`,
      head: branch,
      base: baseBranch,
      body: `Sent from the You Won't Get It writer app.\n\n- File: \`${path}\`\n- Date: ${post.date}\n\n${publishLine}`,
    });
  }
  return { branch, path, prNumber: openPr.number, prUrl: openPr.html_url, unchanged: false };
}

export async function prStatus(gh, blogRepo, number) {
  const { owner: o, repo: r } = splitRepo(blogRepo);
  const pr = await gh.getPr(o, r, number);
  if (pr.merged_at) return 'merged';
  return pr.state; // open | closed
}
