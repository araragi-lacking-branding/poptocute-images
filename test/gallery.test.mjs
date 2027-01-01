// test/gallery.test.mjs
// Public profile pages (src/gallery/): what they show, what they must never show
// (hidden images, tags, artists), escaping, addresses and paging. Runs the real
// Worker over an in-memory D1 with the production schema.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createD1, PROD_SCHEMA } from './helpers/d1.mjs';

const PROD = 'https://cutetopop.com';
const ctx = { waitUntil() {} };
let worker;

before(async () => {
  globalThis.fetch = async (url) => { throw new Error(`unexpected network call: ${url}`); };
  worker = (await import('../src/index.js')).default;
});
beforeEach(() => { console.error = () => {}; console.warn = () => {}; console.log = () => {}; });

// Categories: content=1, character=2, creator=3, source=4
const SEED = `
  INSERT INTO artists (id, name, display_name, bio, vgen_handle, twitter_handle) VALUES
    (1, 'nadetau', 'Nadetau', 'Draws <script>alert(1)</script> cute things', 'nadetau', 'https://x.com/Nadetauu'),
    (2, 'gone', 'Gone Artist', NULL, NULL, NULL),
    (3, 'pair', 'Pair & Co', NULL, NULL, NULL);
  UPDATE artists SET status = 'hidden' WHERE id = 2;
  INSERT INTO credits (id, name, artist_id) VALUES (2, 'Nadetau', 1), (3, 'Gone', 2);
  INSERT INTO tags (id, name, display_name, category_id, description) VALUES
    (1, 'casual', 'casual', 1, NULL),
    (2, 'marin', 'Marin <b>', 2, NULL),
    (3, 'nadetau', 'Nadetau', 3, NULL),
    (4, 'dress-up', 'My Dress Up Darling', 4, 'A series about cosplay "and" sewing'),
    (5, 'secret', 'secret', 1, NULL),
    (6, 'pair-tag', 'Pair & Co', 3, NULL),
    (7, 'bocchi-the-rock!', 'Bocchi the Rock!', 4, NULL);
  UPDATE tags SET status = 'hidden' WHERE id = 5;
  INSERT INTO artist_tags (artist_id, tag_id) VALUES (1, 3), (3, 6);
  INSERT INTO images (id, filename, credit_id, status, alt_text, width, height, created_at) VALUES
    (1, 'images/aaaa000000000001.png', 2, 'active', 'x" onerror="alert(1)', 800, 1200, '2026-12-01 10:00:00'),
    (2, 'images/aaaa000000000002.png', NULL, 'active', NULL, 1000, 1000, '2026-12-01 09:00:00'),
    (3, 'images/aaaa000000000003.png', 2, 'hidden', NULL, NULL, NULL, '2026-12-01 08:00:00'),
    (4, 'images/aaaa000000000004.png', 3, 'active', NULL, NULL, NULL, '2026-12-01 07:00:00'),
    (5, 'images/aaaa000000000005.png', 2, 'active', NULL, NULL, NULL, '2026-12-01 06:00:00');
  INSERT INTO image_tags (image_id, tag_id) VALUES
    (1, 1), (1, 2), (1, 3), (1, 4),
    (2, 6), (2, 4), (2, 7),
    (3, 4), (4, 4), (5, 4), (5, 5);
`;
// Public: 1 (Nadetau, credit + tag) and 2 (Pair & Co, creator tag only).
// Not public: 3 hidden, 4 by a hidden artist, 5 has a hidden tag.

function makeEnv({ extraByNadetau = 0 } = {}) {
  const DB = createD1({ files: PROD_SCHEMA });
  DB.raw.exec(SEED);
  for (let n = 0; n < extraByNadetau; n++) {
    const id = 100 + n;
    DB.raw.exec(`INSERT INTO images (id, filename, credit_id, status, created_at)
      VALUES (${id}, 'images/bbbb000000000${id}.png', 2, 'active', '2026-11-01 00:00:00')`);
  }
  const kv = new Map();
  return {
    DB,
    IMAGES: { async get(key) { return { body: `bytes of ${key}`, httpMetadata: { contentType: 'image/png' } }; } },
    IMAGES_CACHE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } },
    ACCESS_TEAM_DOMAIN: 'kageki.cloudflareaccess.com', ACCESS_AUD: 'aud',
  };
}

const call = (env, path, { origin = PROD, ...init } = {}) => worker.fetch(new Request(origin + path, init), env, ctx);
const html = async (env, path, opts) => {
  const res = await call(env, path, opts);
  return { res, text: await res.text() };
};
const NOT_PUBLIC = ['/image/3"', '/image/4"', '/image/5"', 'aaaa000000000003', 'aaaa000000000004', 'aaaa000000000005'];

test('/artists lists only active artists with public images, with counts', async () => {
  const env = makeEnv();
  const { res, text } = await html(env, '/artists');
  assert.equal(res.status, 200);
  assert.ok(text.includes('href="/artist/nadetau"'));
  assert.ok(text.includes('href="/artist/pair"'), 'artist credited only through a creator tag');
  assert.ok(text.includes('Pair &amp; Co'));
  assert.ok(!text.includes('Gone Artist'));
});

test('artist page: links from the one link rule, escaped bio, only public images', async () => {
  const env = makeEnv();
  const { res, text } = await html(env, '/artist/nadetau');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Security-Policy'), /default-src 'none'.*form-action 'none'.*frame-ancestors 'none'/);
  assert.ok(text.includes('href="https://vgen.co/nadetau"'));
  assert.ok(text.includes('href="https://x.com/Nadetauu"'));
  assert.ok(text.includes('Draws &lt;script&gt;alert(1)&lt;/script&gt; cute things'));
  assert.ok(!text.includes('<script>alert(1)'));
  assert.ok(text.includes('href="/image/1"'));
  for (const bad of NOT_PUBLIC) assert.ok(!text.includes(bad), bad);
  assert.ok(text.includes('href="/series/dress-up"'), 'related series');
  assert.ok(text.includes('<meta name="robots" content="noai, noimageai">'));
  assert.ok(text.includes('<link rel="canonical" href="https://cutetopop.com/artist/nadetau">'));
});

test('artist addresses: case and creator-tag names redirect to the profile; hidden artists 404', async () => {
  const env = makeEnv();
  const upper = await call(env, '/artist/NADETAU', { redirect: 'manual' });
  assert.equal(upper.status, 301);
  assert.equal(upper.headers.get('Location'), 'https://cutetopop.com/artist/nadetau');
  const viaTag = await call(env, '/artist/pair-tag', { redirect: 'manual' });
  assert.equal(viaTag.status, 301);
  assert.equal(viaTag.headers.get('Location'), 'https://cutetopop.com/artist/pair');
  assert.equal((await call(env, '/artist/gone')).status, 404);
  assert.equal((await call(env, '/artist/nobody')).status, 404);
  assert.equal((await call(env, '/artist/%E0%A4%A')).status, 404, 'bad percent-encoding');
});

test('series page: description, related characters and artists, only public images', async () => {
  const env = makeEnv();
  const { res, text } = await html(env, '/series/dress-up');
  assert.equal(res.status, 200);
  assert.ok(text.includes('A series about cosplay &quot;and&quot; sewing'));
  assert.ok(text.includes('2 images on the site'));
  assert.ok(text.includes('href="/character/marin"'));
  assert.ok(text.includes('Marin &lt;b&gt;'));
  assert.ok(text.includes('href="/artist/nadetau"'), 'creator tags link to the artist profile');
  assert.ok(!text.includes('href="/tag/secret"'), 'hidden tag not listed as related');
  for (const bad of NOT_PUBLIC) assert.ok(!text.includes(bad), bad);
});

test('tag addresses: encoded names work, other spellings redirect, hidden tags 404', async () => {
  const env = makeEnv();
  assert.equal((await call(env, '/series/bocchi-the-rock!')).status, 200);
  assert.equal((await call(env, '/series/bocchi-the-rock%21')).status, 200);
  const spaced = await call(env, '/series/Bocchi%20the%20Rock!', { redirect: 'manual' });
  assert.equal(spaced.status, 301);
  assert.equal(spaced.headers.get('Location'), 'https://cutetopop.com/series/bocchi-the-rock!');
  assert.equal((await call(env, '/tag/secret')).status, 404);
  assert.equal((await call(env, '/character/dress-up')).status, 404, 'wrong category');
  assert.equal((await call(env, '/tag/casual')).status, 200);
});

test('/series and /characters list tags that have public images', async () => {
  const env = makeEnv();
  const series = (await html(env, '/series')).text;
  assert.ok(series.includes('href="/series/dress-up"') && series.includes('href="/series/bocchi-the-rock!"'));
  const chars = (await html(env, '/characters')).text;
  assert.ok(chars.includes('href="/character/marin"'));
  env.DB.raw.exec(`UPDATE images SET status = 'hidden' WHERE id = 1`);
  assert.ok(!(await html(env, '/characters')).text.includes('/character/marin'), 'no public image left');
});

test('image page: full credits, tags, escaped alt; non-public images 404', async () => {
  const env = makeEnv();
  const { res, text } = await html(env, '/image/1');
  assert.equal(res.status, 200);
  assert.ok(text.includes('href="/artist/nadetau"'));
  assert.ok(text.includes('href="https://vgen.co/nadetau"'));
  assert.ok(text.includes('alt="x&quot; onerror=&quot;alert(1)"'));
  assert.ok(!text.includes('onerror="alert(1)"'));
  assert.ok(text.includes('href="/series/dress-up"') && text.includes('href="/tag/casual"'));
  assert.ok(!text.includes('/tag/secret'));
  const two = (await html(env, '/image/2')).text;
  assert.ok(two.includes('href="/artist/pair"'), 'credited through the creator tag');
  for (const id of [3, 4, 5, 999]) assert.equal((await call(env, `/image/${id}`)).status, 404, `image ${id}`);
  assert.equal((await call(env, '/image/abc')).status, 404);
});

test('pages link resized copies only, never the uploaded original', async () => {
  const env = makeEnv();
  for (const path of ['/artist/nadetau', '/image/1', '/series/dress-up']) {
    const { text } = await html(env, path);
    const srcs = [...text.matchAll(/<img [^>]*src="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(srcs.length > 0, path);
    for (const src of srcs) assert.match(src, /^\/cdn-cgi\/image\/width=\d+,[^/]*\/images\//, `${path}: ${src}`);
  }
  const grid = (await html(env, '/artist/nadetau')).text;
  assert.ok(grid.includes('/cdn-cgi/image/width=400,'), 'grid uses thumbnails');
  assert.ok(!/srcset="[^"]*width=(1280|1600)/.test(grid), 'no large copies in grids');
});

test('a creator tag with no artist profile gets a plain page; one of a hidden artist never shows', async () => {
  const env = makeEnv();
  // 'orphan': a creator tag whose artist row is gone (artist_tags link removed)
  env.DB.raw.exec(`
    INSERT INTO tags (id, name, display_name, category_id) VALUES (8, 'orphan', 'Orphan Studio', 3);
    INSERT INTO image_tags (image_id, tag_id) VALUES (1, 8);`);
  const { res, text } = await html(env, '/artist/orphan');
  assert.equal(res.status, 200);
  assert.ok(text.includes('Orphan Studio') && text.includes('href="/image/1"'));
  assert.ok((await html(env, '/image/1')).text.includes('href="/artist/orphan"'));
  // 'gone-tag': a creator tag linked to the hidden artist 2: no page, no name
  env.DB.raw.exec(`
    INSERT INTO tags (id, name, display_name, category_id) VALUES (9, 'gone-tag', 'Gone Artist', 3);
    INSERT INTO artist_tags (artist_id, tag_id) VALUES (2, 9);`);
  const gone = await html(env, '/artist/gone-tag');
  assert.equal(gone.res.status, 404);
  assert.ok(!gone.text.includes('Gone Artist'));
});

test('random pick recovers when the cached count is stale', async () => {
  const env = makeEnv();
  await env.IMAGES_CACHE.put('active-count', '50'); // only 2 public images exist
  for (let n = 0; n < 15; n++) {
    const res = await call(env, '/api/random');
    assert.equal(res.status, 200);
    assert.ok([1, 2].includes((await res.json()).id));
    await env.IMAGES_CACHE.put('active-count', '50');
  }
});

test('paging: 24 a page, out-of-range or malformed pages 404', async () => {
  const env = makeEnv({ extraByNadetau: 30 });
  const first = (await html(env, '/artist/nadetau')).text;
  assert.equal((first.match(/<li><a href="\/image\//g) || []).length, 24);
  assert.ok(first.includes('31 images on the site') && first.includes('page 1 of 2'));
  assert.ok(first.includes('href="/artist/nadetau?page=2"'));
  const second = (await html(env, '/artist/nadetau?page=2')).text;
  assert.equal((second.match(/<li><a href="\/image\//g) || []).length, 7);
  for (const q of ['?page=3', '?page=0', '?page=abc', '?page=-1']) {
    assert.equal((await call(env, `/artist/nadetau${q}`)).status, 404, q);
  }
});

test('a takedown (hidden tag, image or artist) removes the image from every page', async () => {
  const env = makeEnv();
  env.DB.raw.exec(`UPDATE tags SET status = 'hidden' WHERE id = 2`); // hide the character tag on image 1
  assert.equal((await call(env, '/image/1')).status, 404);
  assert.equal((await call(env, '/character/marin')).status, 404);
  for (const path of ['/artist/nadetau', '/series/dress-up', '/tag/casual']) {
    assert.ok(!(await html(env, path)).text.includes('href="/image/1"'), path);
  }
  env.DB.raw.exec(`UPDATE artists SET status = 'hidden' WHERE id = 3`); // artist of image 2 (creator tag only)
  assert.equal((await call(env, '/image/2')).status, 404);
  assert.equal((await call(env, '/artist/pair')).status, 404);
  assert.ok(!(await html(env, '/series/dress-up')).text.includes('href="/image/2"'));
});

test('only GET and HEAD; unrelated paths are not taken over', async () => {
  const env = makeEnv();
  assert.equal((await call(env, '/artists', { method: 'POST' })).status, 405);
  assert.equal((await call(env, '/artist/nadetau/extra')).status, 404);
  assert.equal((await call(env, '/image/1', { method: 'HEAD' })).status, 200);
});

test('"request removal" opens an email that already names the image, on the image page and the home page', async () => {
  const env = makeEnv();
  const check = (href) => {
    const url = new URL(href);
    assert.equal(url.protocol + url.pathname, 'mailto:lambda@cutetopop.com');
    assert.equal(url.searchParams.get('subject'), 'Removal request: image 1');
    const body = url.searchParams.get('body');
    for (const part of ['File: aaaa000000000001.png', 'Page: https://cutetopop.com/image/1']) assert.ok(body.includes(part), part);
    assert.ok(!body.includes('__'), 'no placeholder left');
  };
  const unescape = (s) => s.replaceAll('&amp;', '&');

  const image = (await html(env, '/image/1')).text;
  check(unescape(image.match(/<a href="([^"]+)">Request removal<\/a>/)[1]));
  assert.ok(image.includes('<code>aaaa000000000001.png</code>'), 'file name readable without a mail app');

  // The home page script fills the template the same way
  const home = (await html(env, '/')).text;
  const link = home.match(/<a id="removalLink" href="([^"]+)" data-template="([^"]+)">request removal<\/a>/);
  assert.equal(link[1], 'mailto:lambda@cutetopop.com?subject=Removal%20request', 'works before an image has loaded');
  const start = home.indexOf("const removalLink = document.getElementById('removalLink');");
  const code = home.slice(start, home.indexOf('// Display artist credit', start));
  const el = { dataset: { template: unescape(link[2]) } };
  new Function('document', 'data', code)({ getElementById: () => el }, { id: 1, filename: 'images/aaaa000000000001.png' });
  check(el.href);
});

test('main page links tags and artists to the profile pages', async () => {
  const env = makeEnv();
  const { text } = await html(env, '/');
  assert.ok(text.includes('const CATEGORY_ROUTES = {"source":"series","character":"character","creator":"artist","content":"tag"}'));
  assert.ok(text.includes('href="/artists"') && text.includes('href="/series"') && text.includes('href="/characters"'));
  assert.ok(text.includes("e.target.closest('a, #expandBtn')"), 'tapping a tag link navigates instead of toggling');
});
