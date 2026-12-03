// test/vgen-finder.test.mjs
// VGen credit links, the removed footer disclaimer, and the admin image finder,
// tested through the real Worker with an in-memory D1 (test/helpers/d1.mjs).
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

beforeEach(() => {
  console.warn = () => {};
  console.log = () => {};
  console.error = () => {};
});

// Categories: content=1, character=2, creator=3, source=4. Artist 1 is entered
// the way the first commissioned artist was in production: full URLs everywhere.
const SEED = `
  INSERT INTO artists (id, name, display_name, website_url, twitter_handle, pixiv_id, other_links, verified) VALUES
    (1, 'example-artist', 'Example Artist', 'https://vgen.co/ExampleArtist', 'https://x.com/ExampleArtist',
     'https://www.pixiv.net/en/users/11111111', '[]', 1),
    (2, 'plain-artist', 'Plain Artist', NULL, 'javascript:alert(1)', NULL, NULL, 0);
  INSERT INTO credits (id, name, artist_id) VALUES (7, 'Example Artist', 1);
  INSERT INTO tags (id, name, display_name, category_id) VALUES
    (1, 'example-artist', 'Example Artist', 3), (2, 'commission', 'commission', 1),
    (3, 'some-character', 'Some Character', 2), (4, 'plain-artist', 'Plain Artist', 3);
  INSERT INTO artist_tags (artist_id, tag_id) VALUES (1, 1), (2, 4);
  INSERT INTO images (id, filename, original_filename, title, credit_id, status, created_at) VALUES
    (10, 'images/bbbb000000000010.png', 'Commission Final.png', 'Pink logo', 7, 'active', '2026-12-03 17:29:16'),
    (11, 'images/bbbb000000000011.png', 'sketch.png', NULL, NULL, 'hidden', '2026-12-03 17:29:19'),
    (12, 'images/bbbb000000000012.jpg', 'old banner.jpg', NULL, NULL, 'deleted', '2025-11-22 18:00:00');
  INSERT INTO image_tags (image_id, tag_id) VALUES (10, 1), (10, 2), (10, 3), (11, 4);
`;

function makeEnv({ bypass = false } = {}) {
  const DB = createD1({ files: PROD_SCHEMA });
  DB.raw.exec(SEED);
  const IMAGES = {
    async get(key) { return { body: `bytes of ${key}`, httpMetadata: { contentType: 'image/png' } }; },
    async put() {},
  };
  const kv = new Map();
  const IMAGES_CACHE = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } };
  const env = { DB, IMAGES, IMAGES_CACHE, ACCESS_TEAM_DOMAIN: 'kageki.cloudflareaccess.com', ACCESS_AUD: 'aud' };
  if (bypass) env.ACCESS_DEV_BYPASS = 'true';
  return env;
}

const call = (env, path, init = {}) => worker.fetch(new Request(PROD + path, init), env, ctx);
const json = async (res) => JSON.parse(await res.text());

// ---------- Public credit links ----------

test('/api/random gives each creator ready-made credit links (VGen, X, Pixiv) and no raw fields', async () => {
  const env = makeEnv();
  const data = await json(await call(env, '/api/random'));
  assert.equal(data.id, 10, 'the only public image');
  assert.equal(data.creators.length, 1);
  const creator = data.creators[0];
  assert.deepEqual(creator.links, [
    { key: 'vgen', label: 'VGen', url: 'https://vgen.co/ExampleArtist' },
    { key: 'x', label: 'X', url: 'https://x.com/ExampleArtist' },
    { key: 'pixiv', label: 'Pixiv', url: 'https://www.pixiv.net/en/users/11111111' },
  ]);
  for (const raw of ['vgen_handle', 'pixiv_id', 'other_links', 'deviantart_username']) {
    assert.equal(raw in creator, false, `${raw} is not sent`);
  }
  // The older single-artist fields stay for compatibility
  assert.equal(creator.artist_display_name, 'Example Artist');
});

test('the home page has no "images that do not belong to us" disclaimer, has a contact link, and renders links from creator.links', async () => {
  const env = makeEnv();
  const html = await (await call(env, '/')).text();
  assert.doesNotMatch(html, /do not belong to us/i);
  assert.doesNotMatch(html, /class="disclaimer"/);
  assert.match(html, /<a href="mailto:lambda@cutetopop\.com">contact<\/a>/);
  assert.match(html, /function creatorLinksHtml\(creator\)/);
  // The old hand-built twitter.com/<handle> links are gone (they broke on full URLs)
  assert.doesNotMatch(html, /https:\/\/twitter\.com\/\$\{/);
  // The page script still parses
  const script = html.split('<script>')[1].split('</script>')[0];
  assert.doesNotThrow(() => new Function(script));
});

test('public artist API returns links and leaves out bad ones and other_links', async () => {
  const env = makeEnv();
  const list = await json(await call(env, '/api/artists'));
  const plain = list.artists.find((a) => a.name === 'plain-artist');
  assert.deepEqual(plain.links, [], 'a javascript: value never becomes a link');
  assert.equal('other_links' in plain, false);
  const one = await json(await call(env, '/api/artists/1'));
  assert.deepEqual(one.links.map((l) => l.label), ['VGen', 'X', 'Pixiv']);
});

// ---------- Admin: VGen field ----------

test('admin can save a VGen handle; the profile reports the public links and problems', async () => {
  const env = makeEnv({ bypass: true });
  const put = await call(env, '/api/admin/artists/2', {
    method: 'PUT',
    headers: { Origin: PROD, 'Content-Type': 'application/json' },
    body: JSON.stringify({ vgen_handle: '@PlainArtist' }),
  });
  assert.equal(put.status, 200);
  assert.equal(env.DB.raw.prepare('SELECT vgen_handle FROM artists WHERE id = 2').get().vgen_handle, '@PlainArtist');
  const data = await json(await call(env, '/api/admin/artists/2'));
  const artist = data.artist || data;
  assert.deepEqual(artist.links, [{ key: 'vgen', label: 'VGen', url: 'https://vgen.co/PlainArtist' }]);
  assert.deepEqual(artist.link_problems.map((p) => p.field), ['twitter_handle']);
});

test('a malformed other_links value does not lock the artist editor', async () => {
  const env = makeEnv({ bypass: true });
  env.DB.raw.exec("UPDATE artists SET other_links = '{not json' WHERE id = 1");
  const res = await call(env, '/api/admin/artists/1');
  assert.equal(res.status, 200);
  const data = await json(res);
  const artist = data.artist || data;
  assert.deepEqual(artist.other_links, []);
  assert.equal(artist.links.length, 3);
  assert.equal((await call(env, '/api/admin/artists')).status, 200);
});

test('admin can create an artist with a VGen handle', async () => {
  const env = makeEnv({ bypass: true });
  const res = await call(env, '/api/admin/artists', {
    method: 'POST',
    headers: { Origin: PROD, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'new-artist', display_name: 'New Artist', vgen_handle: 'NewArtist' }),
  });
  assert.equal(res.status, 201, await res.clone().text());
  assert.equal(env.DB.raw.prepare("SELECT vgen_handle FROM artists WHERE name = 'new-artist'").get().vgen_handle, 'NewArtist');
});

// ---------- Admin: image finder ----------

test('admin image list carries what the finder searches: names, title, tags, status (hidden and deleted too)', async () => {
  const env = makeEnv({ bypass: true });
  const data = await json(await call(env, '/api/admin/images?limit=1000'));
  assert.deepEqual(data.images.map((i) => i.id), [11, 10, 12], 'newest first');
  const img = data.images.find((i) => i.id === 10);
  assert.equal(img.original_filename, 'Commission Final.png');
  assert.equal(img.title, 'Pink logo');
  assert.deepEqual([...img.tags].sort(), ['Example Artist', 'Some Character', 'commission']);
  assert.equal(img.artist_display_name, 'Example Artist');
  assert.deepEqual(data.images.find((i) => i.id === 12).tags, []);
  assert.equal('tag_names' in img, false);
});

test('admin images page has the finder and opens /admin/images?image=<id>; its script parses', async () => {
  const env = makeEnv({ bypass: true });
  const html = await (await call(env, '/admin/images?image=10')).text();
  assert.match(html, /id="finder-search"/);
  assert.match(html, /function openImageById\(id\)/);
  assert.match(html, /get\('image'\)/);
  assert.match(html, /history\.replaceState\(null, '', '\/admin\/images\?image=' \+ image\.id\)/);
  const script = html.split('<script>')[1].split('</script>')[0];
  assert.doesNotThrow(() => new Function(script));
  // Regex escapes survive the server-side template literal
  assert.match(script, /split\(\/\\s\+\/\)/);
  assert.match(script, /\/\^\\d\+\$\//);
});

test('admin artists page has the VGen field instead of the never-saved ArtStation field', async () => {
  const env = makeEnv({ bypass: true });
  const html = await (await call(env, '/admin/artists')).text();
  assert.match(html, /id="artist-vgen"/);
  assert.doesNotMatch(html, /artist-artstation/);
  assert.match(html, /function publicLinksHtml\(artist\)/);
  const script = html.split('<script>')[1].split('</script>')[0];
  assert.doesNotThrow(() => new Function(script));
});
