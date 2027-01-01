# Guidance for AI coding agents: poptocute-images

This file is for any AI agent working in this repository (Claude Code reads it through `CLAUDE.md`). It replaces the earlier `.github/copilot-instructions.md`.

## Purpose
This project is an experiment in AI-driven development. The maintainer intends almost all code, review and deployment to be done by AI agents, as a way to study ethics, technical transparency and media attribution in practice. The README's human-written sections on art attribution, takedowns, funding and tracking are the project's commitments. Changes must not work against them. That means no ads or monetization, minimal tracking, crediting artists, and honoring takedown requests, including in backups.

Work so that a person can follow it later: explain what you're changing and why, make small focused commits with clear messages, and say plainly what you verified and what you didn't.

## How changes reach production
1. Work on a branch and open a PR. `main` is protected: no direct pushes, no force-pushes, no deletion, and the `checks` CI job must pass.
2. CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run lint`, `npm test` and `wrangler deploy --dry-run`. It uses no Cloudflare credentials.
3. **Merging to `main` deploys to production** through Cloudflare Workers Builds, but only when the merge touches a watched path: `src/`, `public/`, `wrangler.toml`, `schema.sql`, `package.json` or `package-lock.json`. Docs, CI, script and test changes merge without a deploy.
4. The maintainer allows an agent to merge its own PRs **after auditing them**. Review the full diff, confirm CI passed, look for risky patterns (secrets, new network calls, weaker auth, destructive commands), and state what will ship. After a deploy, check the live site (`/`, `/api/random`, `/admin` → Access login, `www` → redirect) and report the deployed version. The rollback is `npx wrangler rollback`.
5. Always confirm with the maintainer first before history rewrites, force-pushes, deleting data or Cloudflare resources, or changing tokens or Access.

## Key files
- `src/index.js`: main Worker entry (`fetch` and `scheduled`). Holds the routing, the public API (`handleAPI`), the `www` → apex redirect, and the admin gate. Its named exports must all be functions: workerd refuses to start a Worker whose main module exports a plain value.
- `src/lib/access.js`: verifies the Cloudflare Access JWT on every `/admin` and `/api/admin/*` request.
- `src/admin/routes.js`: admin UI routes and `/api/admin/*` handlers.
- `src/admin/upload.js`: upload flow (R2 put, SHA-256 deduplication into `images.file_hash`, metadata extraction).
- `src/handlers/random.js`: random image selection.
- `src/lib/metadata-extractor.js`: image metadata parsing used by uploads and backfills.
- `src/blog/pages.js`, `src/blog/data.js`: the public blog (`/blog`, server-rendered, no client JS of our own, strict CSP whose only script source is the Cloudflare Web Analytics beacon; inline scripts stay blocked) and its D1 queries. Public reads return only published posts and active tags.
- `src/admin/blog.js`: `/api/admin/posts` and the `/admin/blog` editor. The editor's browser code is a real function serialised with `toString()`; keep the `__name` shim in its `<script>` (Wrangler's bundler inserts `__name(...)` calls).
- `src/gallery/pages.js`, `src/gallery/data.js`: the public profile pages (`/artists`, `/artist/<name>`, `/series`, `/characters`, `/series|character|tag/<name>`, `/image/<id>`), server-rendered with the blog's CSP and no client JS of our own. Grids page 24 at a time and show only resized thumbnails (`src/lib/image-urls.js`); keep it that way, it is part of the anti-scraping design. `/artist/<name>` also serves creator tags that have no artist profile, but never a tag linked to a hidden or deleted artist (no name leaks after a takedown). `notFoundPage`/`errorPage` there are also the site-wide error pages: `src/index.js` sends every unmatched address, and any uncaught error, to them when a browser asks for HTML (`Accept: text/html`), and short plain text otherwise (bots, `<img>` loads). They make no database reads and never echo the requested address.
- `src/lib/image-urls.js`: the one place that builds resized image addresses (`/cdn-cgi/image/...`). Under `wrangler dev` (no Image Resizing) the Worker answers those addresses itself with the plain file, so they work locally too. The original stays reachable at `/images/<file>`: the thumbnails slow bulk copying, they don't prevent it, so don't describe them as protection. A Cloudflare firewall rule allows only the exact option strings the site uses (here and in `src/handlers/random.js`), so strangers can't use up the resizing allowance: a new size must be added to that rule before the code ships, or its images return 403.
- `src/lib/removal-mail.js`: the text of the "request removal" email, used by the image page and the home page.
- `src/lib/artist-links.js`: the one rule that turns artist profile fields (website, VGen, X, Pixiv, Instagram, DeviantArt, other_links) into public credit links. Every public place that shows artist links uses its output (`links`); don't build social URLs by hand elsewhere.
- `src/lib/markdown.js`: the blog's Markdown subset. It escapes everything first and allows only http(s)/relative links and `/images/` images. Keep it that way: posts must not be able to add scripts or third-party requests.
- `src/lib/fonts.js`, `public/fonts/`: the site fonts (SIL OFL), self-hosted so visitors never contact a font provider: Noto Serif JP 500 for reading text (`BODY_TEXT_CSS`), Hina Mincho for the site name and titles only (`DISPLAY_TEXT_CSS`). Put `fontHead()` (or `fontHead({ display: true })` on pages with titles) in the page head; pages with a CSP need `style-src 'self'` and `font-src 'self'`. Regenerate with `node scripts/self-host-font.mjs --family "<name>" --weight <n>` (new version = new directory, so the one-year cache in `public/_headers` stays safe). Don't link Google Fonts directly.
- `openapi-schema.yaml`: the API contract. Keep it in sync with endpoint changes.
- `wrangler.toml`: bindings, routes, cron, and the Access identifiers (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`).
- `test/`: offline `node:test` suites. They need no network or Cloudflare account.
- `scripts/backup-d1.mjs`: D1 backup, verified restore, and `--restore-local` for dev data.

## Security rules
- `/admin` and `/api/admin/*` are protected twice: by Cloudflare Access at the edge (on `cutetopop.com` only), and by the Worker's own JWT check. Never remove or weaken either one, and never add a code path that serves admin handlers without `verifyAccessRequest`.
- The only public hostname is `cutetopop.com`. `www.cutetopop.com` redirects to it in the Worker, and `workers_dev` and `preview_urls` are off. Don't add routes, custom domains or subdomains without covering admin for them.
- Admin writes (POST/PUT/PATCH/DELETE) are refused when they come from another origin (`src/lib/request-guards.js`, applied in `src/index.js` after the Access check). Keep that check in front of every admin handler, and keep `withAdminHeaders` on admin responses (no framing, no sniffing).
- Public image rules live in `src/lib/visibility.js` (`PUBLIC_IMAGE_FROM` / `PUBLIC_IMAGE_WHERE`, `isImagePublic`). Every public path that lists or serves images must use them (including the KV count in `src/admin/sync.js`, which the random pick depends on); don't copy the condition by hand, so hiding an image, tag or artist removes it everywhere, including `/images/<file>`. Public paths that show a tag's name on its own (the blog) use `PUBLIC_TAG_WHERE` from the same file, so hiding an artist also removes their creator tag. Admin pages load images through `/api/admin/files/`.
- Never build SQL from request values: bind them (`?`). Escape every database value written into HTML (`src/lib/html.js` on the server, `escapeHtml`/`esc` in page scripts), and only output http(s) links from stored URLs.
- Minimal tracking: never log or store visitor IPs, user agents or locations. Keep `invocation_logs = false` and traces off in `wrangler.toml` (they record those fields for every request); `console.log` messages must not include request headers.
- `ACCESS_DEV_BYPASS` belongs only in `.dev.vars` for local development. Never put it in `wrangler.toml` or production.
- No secrets in the repo. Cloudflare bindings and the Access IDs in `wrangler.toml` are public identifiers.
- Don't add external network calls or third-party services without saying so and documenting their configuration. The Worker's only outbound call is the Access certificates fetch.

## Runtime patterns and conventions
- **Bindings:** `env.DB` (D1), `env.IMAGES` (R2), `env.IMAGES_CACHE` (KV). Update `wrangler.toml` if you add one.
- **KV keys:** `active-count` (text count) used by `getRandomImage`; `images-list` (JSON array of filenames) is still written by the sync but no longer served (`/images.json` was retired 2026-12-04).
- **DB access:** `env.DB.prepare(...).all()/first()/run()` with inline SQL. Prefer indexed lookups. For random rows, avoid `ORDER BY RANDOM()`: read the count (from KV if possible), then `SELECT ... LIMIT 1 OFFSET X`.
- **Uploads:** max 10 MB; MIME types `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/avif` (`src/admin/upload.js`). Deduplication uses `images.file_hash`.
- **Tag categories:** `content`, `character`, `creator`, `source`. Creating a `creator` tag also creates or links an `artists` row (`routes.js: createTag`).
- **Images** are served from R2 via `env.IMAGES.get(filename)`; production uses Cloudflare Image Resizing at `/cdn-cgi/image/...`.
- **Scheduled and background work** logs errors but doesn't throw. Use `ctx.waitUntil` or a fire-and-forget `syncKVCache(env).catch(...)`.
- When iterating large sets, use small batches with short pauses (see `scripts/backfill-image-metadata.js`).

## Commands
- `npm ci`, then `npm run lint` and `npm test`: the same checks as CI.
- `npx wrangler dev`: local Worker. It has no Access in front, so `/admin` returns 403 unless `.dev.vars` contains `ACCESS_DEV_BYPASS = "true"`.
- Local data: `node scripts/backup-d1.mjs --verify` (export from production), then `node scripts/backup-d1.mjs --restore-local backups/d1/<file>.sql`.
- D1 queries: `npx wrangler d1 execute cutetopop-db --remote --command "SELECT ..."`. Writes to `--remote` change production; use `--local` unless production is the intent.
- Schema migrations: `npx wrangler d1 execute cutetopop-db --local --file migrations/<file>.sql`. Never `wrangler d1 migrations apply`: `d1_migrations` is empty on both databases (0001-0004 were applied by hand), so it would re-run them. A migration that new code depends on must reach production before or with the deploy.
- `scripts/test-artist-api.js` and `scripts/test-duplicate-prevention.js` **write data**. Run them only against `wrangler dev`.
- Manual KV sync: `POST /api/admin/sync`, or `node scripts/sync-kv.js`.

## Changing an endpoint
1. State the goal and the steps.
2. Update `openapi-schema.yaml`.
3. Implement it in `src/index.js` (public `/api/*`) or `src/admin/routes.js` (`/api/admin/*`) following the existing patterns, including CORS and error handling.
4. Add or update tests in `test/` where the logic can be tested offline.
5. Run it locally with `wrangler dev` and exercise the endpoint.
6. Keep the API's existing public behavior unless the change is asked for. If response shapes change, update the README and OpenAPI.
