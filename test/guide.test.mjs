// test/guide.test.mjs
// /guide (src/gallery/guide.js): the guide for artists. A fixed page: no database,
// the profile pages' headers, every linked file present in public/guide-files,
// and a "for artists" link in each footer.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { GUIDE_FILES } from '../src/gallery/guide.js';

const PROD = 'https://cutetopop.com';
const ctx = { waitUntil() {} };
let worker;

before(async () => {
  globalThis.fetch = async (url) => { throw new Error(`unexpected network call: ${url}`); };
  worker = (await import('../src/index.js')).default;
});
beforeEach(() => { console.error = () => {}; console.warn = () => {}; console.log = () => {}; });

// Any database or bucket use fails the test: the guide must not need them
const trap = new Proxy({}, { get() { throw new Error('the guide must not touch bindings'); } });
const env = { DB: trap, IMAGES: trap, IMAGES_CACHE: trap, ACCESS_TEAM_DOMAIN: 'kageki.cloudflareaccess.com', ACCESS_AUD: 'aud' };
const call = (path, init = {}) => worker.fetch(new Request(PROD + path, init), env, ctx);

test('/guide renders without touching the database, with the profile pages\' headers', async () => {
  const res = await call('/guide');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/html/);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const text = await res.text();
  assert.match(text, /<title>A guide for artists/);
  assert.match(text, /<link rel="canonical" href="https:\/\/cutetopop\.com\/guide">/);
  assert.match(text, /noai, noimageai/);
  assert.doesNotMatch(text, /<script/i, 'no scripts of our own');
});

test('/guide carries his commitments and contacts', async () => {
  const text = (await (await call('/guide')).text()).replace(/\s+/g, ' ');
  for (const needle of [
    'The look', 'Site materials', 'Files', 'What we need to credit you', 'Your work, your say', 'Contact',
    'short of explicit (18+)', 'Nothing hateful', 'Hand-made art only', 'pay fairly', 'Lambdadelta',
    'mailto:lambda@cutetopop.com', 'https://x.com/cutetopop', 'not our art', 'can\'t stop a determined scraper',
  ]) assert.ok(text.includes(needle), `missing: ${needle}`);
  assert.ok(!text.includes('gag edit'), 'the gag-edit framing was dropped (his word 12-19)');
});

test('/guide/ (trailing slash) is the same page; other methods are refused', async () => {
  assert.equal((await call('/guide/')).status, 200);
  assert.equal((await call('/guide', { method: 'HEAD' })).status, 200);
  const post = await call('/guide', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
});

test('every /guide-files/ link on the page exists in public/guide-files, and every listed file is linked', async () => {
  const text = await (await call('/guide')).text();
  const linked = new Set([...text.matchAll(/(?:href|src)="\/guide-files\/([^"]+)"/g)].map((m) => m[1]));
  assert.ok(linked.size >= GUIDE_FILES.length);
  for (const name of linked) {
    assert.ok(existsSync(new URL(`../public/guide-files/${name}`, import.meta.url)), `missing file: ${name}`);
  }
  for (const name of GUIDE_FILES) assert.ok(linked.has(name), `not linked: ${name}`);
});

test('label SVGs are plain drawings: no scripts, event handlers or outside references', () => {
  for (const name of GUIDE_FILES.filter((n) => n.endsWith('.svg'))) {
    const svg = readFileSync(new URL(`../public/guide-files/${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(svg, /<script|\son\w+=|href=|<foreignObject/i, name);
  }
});

test('/guide-files/* get a day\'s cache, nosniff and an inert CSP', () => {
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  const block = headers.split(/\r?\n\r?\n/).find((b) => b.includes('/guide-files/*'));
  assert.ok(block, 'no /guide-files/* rule in public/_headers');
  assert.match(block, /Cache-Control: public, max-age=86400/);
  assert.match(block, /X-Content-Type-Options: nosniff/);
  assert.match(block, /Content-Security-Policy: default-src 'none'/);
});

test('footers link the guide: profile pages, blog and main page', async () => {
  const text = await (await call('/guide')).text();
  assert.match(text, /<footer>[\s\S]*href="\/guide">for artists<\/a>[\s\S]*<\/footer>/);
  for (const file of ['../src/blog/pages.js', '../src/index.js']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(src, /href="\/guide">for artists<\/a>/, file);
  }
});
