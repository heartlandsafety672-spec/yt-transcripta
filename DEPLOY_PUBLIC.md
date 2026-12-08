# YT Transcripta — Public Hosting & Google Search Guide

Your app already includes:
- Production `Dockerfile` (Node 22 + `yt-dlp` + `ffmpeg` + Noto/DejaVu Unicode fonts)
- `render.yaml` (1-click Render.com Blueprint) and `railway.json`
- Google SEO tags + OpenGraph + JSON-LD in `client/index.html`
- Dynamic `/robots.txt` and `/sitemap.xml`
- `ADMIN_TOKEN` protection for `PUT /api/providers` on public deployments

---

## Option A: Free Public Website + Google Indexing (Recommended: GitHub + Render)

1. **Create a GitHub repository** at https://github.com/new (e.g., `yt-transcripta`).
2. **Push `yt-transcripta/` to GitHub** (from inside `yt-transcripta/`):
   ```bash
   git init
   git add .
   git commit -m "Initial YT Transcripta release"
   git branch -M main
   git remote add origin https://github.com/<YOUR_USERNAME>/yt-transcripta.git
   git push -u origin main
   ```
   *(If `gh` CLI is logged in, you can also run `gh repo create yt-transcripta --public --source=. --push`.)*
3. **Deploy live on Render**:
   - Open https://dashboard.render.com/blueprints
   - Click **New Blueprint Instance** → select your `yt-transcripta` GitHub repo → Render reads `render.yaml` automatically.
   - Add your `LLM_API_KEY` / `STT_API_KEY` (e.g., free-tier Groq or Gemini key) in Render Environment Variables.
   - Render gives you a permanent public HTTPS link like:
     `https://yt-transcripta.onrender.com`
   - *(Alternative: deploy via Railway at https://railway.app/new using `railway.json`.)*
4. **Submit your public URL to Google Search**:
   - Open Google Search Console: https://search.google.com/search-console
   - Click **Add property** → **URL prefix** → paste your public URL (e.g., `https://yt-transcripta.onrender.com`)
   - Verify ownership (via DNS or HTML tag) and submit your sitemap:
     `https://yt-transcripta.onrender.com/sitemap.xml`
   - Use **URL Inspection → Request Indexing** so Google indexes it faster.

---

## Option B: Instant Temporary Public Link from This Phone (Cloudflare Tunnel)

If you just want a quick shareable link right now while your phone stays on:
1. Terminal 1 — build and run production server:
   ```bash
   cd yt-transcripta
   TERMUX__PREFIX=$PREFIX LD_PRELOAD=$PREFIX/lib/libtermux-exec.so pnpm build
   NODE_ENV=production PORT=4178 node dist-server/server/index.js
   ```
2. Terminal 2 — open public HTTPS tunnel:
   ```bash
   cloudflared tunnel --url http://127.0.0.1:4178
   ```
   Cloudflare prints a live `https://....trycloudflare.com` URL immediately (note: this URL stops working when your phone/terminal stops, so use Option A for permanent Google Search visibility).
