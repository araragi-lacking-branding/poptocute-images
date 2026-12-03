// test/artist-links.test.mjs
// The rule that turns artist profile fields into public credit links
// (src/lib/artist-links.js), with synthetic profiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeArtistLinks, artistLinks } from '../src/lib/artist-links.js';

const urls = (artist) => artistLinks(artist).map((l) => `${l.label} ${l.url}`);

test('a bare handle and a full profile link give the same link', () => {
  for (const value of ['Example_Artist', '@Example_Artist', 'https://x.com/Example_Artist', 'x.com/Example_Artist']) {
    assert.deepEqual(urls({ twitter_handle: value }), ['X https://x.com/Example_Artist'], value);
  }
  // twitter.com links are kept as given (same site)
  assert.deepEqual(urls({ twitter_handle: 'https://twitter.com/someone' }), ['X https://twitter.com/someone']);
  assert.deepEqual(urls({ vgen_handle: 'SomeArtist' }), ['VGen https://vgen.co/SomeArtist']);
  assert.deepEqual(urls({ vgen_handle: 'https://vgen.co/SomeArtist' }), ['VGen https://vgen.co/SomeArtist']);
  assert.deepEqual(urls({ instagram_handle: '@some.artist' }), ['Instagram https://www.instagram.com/some.artist/']);
  assert.deepEqual(urls({ deviantart_username: 'some-artist' }), ['DeviantArt https://www.deviantart.com/some-artist']);
});

test('pixiv takes the numeric user id or a pixiv link', () => {
  assert.deepEqual(urls({ pixiv_id: '12345678' }), ['Pixiv https://www.pixiv.net/en/users/12345678']);
  assert.deepEqual(urls({ pixiv_id: 'https://www.pixiv.net/en/users/12345678' }), ['Pixiv https://www.pixiv.net/en/users/12345678']);
  const { links, problems } = describeArtistLinks({ pixiv_id: 'somename' });
  assert.deepEqual(links, []);
  assert.equal(problems[0].field, 'pixiv_id');
});

test('the shape the live profile was entered in (every field a full URL) gives correct links', () => {
  // Same shape as production artist 13 on 2026-12-03, with made-up values
  const artist = {
    website_url: 'https://vgen.co/ExampleArtist',
    twitter_handle: 'https://x.com/ExampleArtist',
    pixiv_id: 'https://www.pixiv.net/en/users/11111111',
    other_links: '[]',
  };
  assert.deepEqual(urls(artist), [
    'VGen https://vgen.co/ExampleArtist',
    'X https://x.com/ExampleArtist',
    'Pixiv https://www.pixiv.net/en/users/11111111',
  ]);
  // ...and the same VGen page in both the website and VGen fields shows once
  assert.deepEqual(urls({ ...artist, vgen_handle: 'ExampleArtist' }), urls(artist));
});

test('a link to a different site than its field is left out and reported', () => {
  const { links, problems } = describeArtistLinks({
    twitter_handle: 'https://www.pixiv.net/en/users/1',
    vgen_handle: 'https://evil.example/vgen.co',
    instagram_handle: 'https://instagram.com.evil.example/x',
  });
  assert.deepEqual(links, []);
  assert.deepEqual(problems.map((p) => p.field).sort(), ['instagram_handle', 'twitter_handle', 'vgen_handle']);
});

test('only http(s) links are ever produced', () => {
  const hostile = {
    website_url: 'javascript:alert(1)',
    twitter_handle: 'javascript:alert(1)',
    vgen_handle: 'data:text/html,<script>alert(1)</script>',
    instagram_handle: '"><img src=x onerror=alert(1)>',
    deviantart_username: '../../admin',
    other_links: JSON.stringify(['javascript:alert(1)', { url: 'ftp://x.example' }]),
  };
  const { links, problems } = describeArtistLinks(hostile);
  assert.deepEqual(links, []);
  assert.equal(problems.length, 5);
  for (const link of artistLinks({ website_url: 'http://example.com', twitter_handle: 'ok_name' })) {
    assert.match(link.url, /^https?:\/\//);
  }
});

test('a plain website stays "Website"; other_links get their label or host name', () => {
  assert.deepEqual(urls({
    website_url: 'https://artist.example/',
    other_links: JSON.stringify([{ url: 'https://ko-fi.com/someone', label: 'Ko-fi' }, 'https://bsky.app/profile/someone']),
  }), [
    'Website https://artist.example/',
    'Ko-fi https://ko-fi.com/someone',
    'bsky.app https://bsky.app/profile/someone',
  ]);
  // Broken JSON in other_links is ignored, not an error
  assert.deepEqual(urls({ other_links: '{not json' }), []);
});

test('empty profiles give no links and no problems', () => {
  assert.deepEqual(describeArtistLinks({}), { links: [], problems: [] });
  assert.deepEqual(describeArtistLinks({ twitter_handle: '  ', website_url: null }), { links: [], problems: [] });
});
