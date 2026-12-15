// test/error-pages.test.mjs
// The site's own "not found" and "something went wrong" pages (src/index.js,
// src/gallery/pages.js): browsers get a page in the site's look, image tags,
// scripts and bots get short plain text, and a crash never shows Cloudflare's
// own error page. Runs the real Worker over an in-memory D1.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createD1, PROD_SCHEMA } from './helpers/d1.mjs';

const PROD = 'https://cutetopop.com';
const ctx = { waitUntil() {} };
const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const IMG_TAG = 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8';
let worker;

before(async () => {
  globalThis.fetch = async (url) => { throw new Error(`unexpected network call: ${url}`); };
  worker = (await import('../src/index.js')).default;
});
beforeEach(() => { console.error = () => {}; console.warn = () => {}; console.log = () => {}; });

const SEED = `
  INSERT INTO images (id, filename, status) VALUES
    (1, 'images/aaaa000000000001.png', 'active'),
    (2, 'images/aaaa000000000002.png', 'hidden');
`;

function makeEnv({ assets } = {}) {
  const DB = createD1({ files: PROD_SCHEMA });
  DB.raw.exec(SEED);
  const kv = new Map();
  const env = {
    DB,
    IMAGES: { async get(key) { return { body: `bytes of ${key}`, httpMetadata: { contentType: 'image/png' } }; } },
    IMAGES_CACHE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } },
    ACCESS_TEAM_DOMAIN: 'kageki.cloudflareaccess.com', ACCESS_AUD: 'aud',
  };
  if (assets) env.ASSETS = { fetch: assets };
  return env;
}

const call = (env, path, accept, init = {}) => worker.fetch(
  new Request(PROD + path, { ...init, headers: accept ? { Accept: accept } : {} }), env, ctx);
const read = async (res) => ({ res, text: await res.text() });

function assertSitePage(res, text, status) {
  assert.equal(res.status, status);
  assert.match(res.headers.get('Content-Type'), /^text\/html/);
  assert.match(res.headers.get('Content-Security-Policy'), /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.ok(text.startsWith('<!DOCTYPE html>'));
  assert.ok(text.includes('href="/"'), 'a way back to the site');
  assert.ok(text.includes('href="/artists"'), 'site navigation');
  assert.ok(!text.includes('rel="canonical"'), 'error pages are never canonical');
  assert.ok(!/<script\b/i.test(text), 'no scripts of our own');
}

test('unknown address: a browser gets the site page, everything else plain text', async () => {
  const env = makeEnv();
  const page = await read(await call(env, '/no-such-page', BROWSER));
  assertSitePage(page.res, page.text, 404);
  assert.ok(page.text.includes('Nothing here'));
  assert.ok(page.text.includes('no page at this address'));
  assert.equal(page.res.headers.get('Vary'), 'Accept');
  assert.equal(page.res.headers.get('Cache-Control'), 'public, max-age=30');

  for (const accept of [null, '*/*', 'application/json', IMG_TAG]) {
    const plain = await read(await call(env, '/wp-login.php', accept));
    assert.equal(plain.res.status, 404, String(accept));
    assert.equal(plain.text, 'Not Found');
    assert.match(plain.res.headers.get('Content-Type'), /^text\/plain/);
    assert.equal(plain.res.headers.get('Vary'), 'Accept');
  }
});

test('the not-found page never echoes the requested address', async () => {
  const env = makeEnv();
  const { res, text } = await read(await call(env, '/%3Cscript%3Ealert(1)%3C/script%3E/x"y', BROWSER));
  assert.equal(res.status, 404);
  assert.ok(!text.includes('alert(1)'));
  assert.ok(!text.includes('%3Cscript'));
});

test('static assets pass through; only their 404s become the site page', async () => {
  const seen = [];
  const env = makeEnv({
    assets: async (req) => {
      const path = new URL(req.url).pathname;
      seen.push(path);
      if (path === '/fonts/x.woff2') return new Response('font', { status: 200 });
      if (path === '/fonts/') return new Response(null, { status: 307, headers: { Location: '/fonts' } });
      return new Response('asset 404', { status: 404 });
    },
  });
  const font = await read(await call(env, '/fonts/x.woff2', BROWSER));
  assert.equal(font.res.status, 200);
  assert.equal(font.text, 'font');
  assert.equal((await call(env, '/fonts/', BROWSER, { redirect: 'manual' })).status, 307);
  const missing = await read(await call(env, '/missing.txt', BROWSER));
  assertSitePage(missing.res, missing.text, 404);
  assert.ok(!missing.text.includes('asset 404'));
  assert.deepEqual(seen, ['/fonts/x.woff2', '/fonts/', '/missing.txt']);
});

test('missing or non-public image: page in a tab, plain text for <img> and scripts', async () => {
  const env = makeEnv();
  for (const path of ['/images/aaaa000000000002.png', '/images/aaaa000000000009.png', '/images/x']) {
    const tab = await read(await call(env, path, BROWSER));
    assertSitePage(tab.res, tab.text, 404);
    assert.ok(tab.text.includes("That image doesn't exist (or isn't public)."), path);
    assert.ok(!tab.text.includes('aaaa'), 'file name not echoed');

    for (const accept of [IMG_TAG, null]) {
      const img = await read(await call(env, path, accept));
      assert.equal(img.res.status, 404);
      assert.equal(img.text, 'Image not found');
      assert.equal(img.res.headers.get('Cache-Control'), 'public, max-age=60');
    }
  }
  // a public image still loads in a tab
  assert.equal((await call(env, '/images/aaaa000000000001.png', BROWSER)).status, 200);
});

test('a crash shows the site error page to browsers, never Cloudflare\'s', async () => {
  const env = makeEnv({ assets: async () => { throw new Error('boom: internal detail'); } });
  const page = await read(await call(env, '/anything', BROWSER));
  assertSitePage(page.res, page.text, 500);
  assert.ok(page.text.includes('Something went wrong'));
  assert.ok(!page.text.includes('internal detail'));
  assert.equal(page.res.headers.get('Cache-Control'), 'no-store');

  const plain = await read(await call(env, '/anything'));
  assert.equal(plain.res.status, 500);
  assert.equal(plain.text, 'Internal Server Error');
  assert.equal(plain.res.headers.get('Cache-Control'), 'no-store');
});

test('profile-page 404s and 500s share the same pages', async () => {
  const env = makeEnv();
  const missing = await read(await call(env, '/image/999'));
  assertSitePage(missing.res, missing.text, 404);
  assert.ok(missing.text.includes('see a random image'));

  env.DB = { prepare() { throw new Error('D1 down: secret detail'); } };
  const broken = await read(await call(env, '/artists'));
  assertSitePage(broken.res, broken.text, 500);
  assert.ok(!broken.text.includes('secret detail'));
  assert.equal(broken.res.headers.get('Cache-Control'), 'no-store');
});
