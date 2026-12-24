# You Won't Get It

A personal blog. Not for you.

## One-time setup

### 1. Install Hugo

```bash
brew install hugo
```

### 2. Clone this repo and add the theme

```bash
git clone https://github.com/YOUR_USERNAME/youwontgetit.git
cd youwontgetit
git submodule add https://github.com/clente/hugo-bearcub.git themes/hugo-bearcub
```

### 3. Update `hugo.toml`

Replace `YOUR_GITHUB_USERNAME` with your actual GitHub username in the `baseURL` line.

### 4. Enable GitHub Pages

In your repo on GitHub:
- Go to **Settings → Pages**
- Under **Source**, select **GitHub Actions**

### 5. Push

```bash
git add .
git commit -m "init"
git push
```

The GitHub Action will build and deploy automatically. Your site will be live at:
`https://YOUR_USERNAME.github.io/youwontgetit/`

---

## Writing a new post

Option A — just create a file:
```bash
# Create a new markdown file in content/posts/
# Use Typora, iA Writer, or whatever you like
```

Option B — use Hugo's scaffolding:
```bash
hugo new posts/whatever-thought.md
```

Then edit the file, and:
```bash
git add .
git commit -m "thought"
git push
```

That's it. Live in ~30 seconds.

## Local preview

```bash
hugo server -D
# → http://localhost:1313/youwontgetit/
```

## Theme

[hugo-bearcub](https://github.com/clente/hugo-bearcub) — deliberately minimal, text-first, no JavaScript, no tracking.

---

## Writer app (iPhone and Mac)

A small installable web app for catching thoughts and turning them into posts. It lives in
`static/write/`, so Hugo publishes it with the blog at
`https://philwatt.github.io/youwontgetit/write/`. It holds no secrets: your GitHub token is
entered on each device and stays in that device's storage.

What it does:

- **Thoughts:** jot something down (works offline). Select a few and press **Start a post**.
- **Posts:** write in Markdown with a preview, or pull in a published post to edit.
- **Send to blog:** opens a pull request with `content/posts/<slug>.md` using this repo's
  front matter (`title`, `date`, `draft`). Nothing goes to `main` until you merge.
  Untick *Publish when the pull request is merged* to send it with `draft: true`.
- **Sync (optional):** thoughts and drafts sync between devices as Markdown files in a
  **private** repo (`thoughts/<id>.md`, `drafts/<id>.md`). The app refuses a public repo.

### Token

Create a fine-grained token at GitHub → Settings → Developer settings → Fine-grained tokens:

- Repository access: only `youwontgetit` and your private notes repo
- Permissions: **Contents** read and write, **Pull requests** read and write
- An expiry date you're comfortable with

### Install

- **iPhone:** open the app URL in Safari → Share → **Add to Home Screen** → open it from the
  Home Screen → Settings → paste the token → Test connection.
- **Mac:** open the URL in Safari → File → **Add to Dock** (macOS Sonoma or later), or
  install it from Chrome's address bar. Then add the token in Settings.

### Tests

```bash
node --test tests/writer/*.test.mjs
```

The tests run the real sync and publish code against an in-memory fake of the GitHub API.
