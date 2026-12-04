// src/gallery/data.js
// D1 reads for the public profile pages (src/gallery/pages.js). Every image they
// return passes the site-wide public-image rule (src/lib/visibility.js), and only
// active tags and artists are shown, so hiding an image, tag or artist removes it
// from these pages too.

import { PUBLIC_IMAGE_FROM, PUBLIC_IMAGE_WHERE } from '../lib/visibility.js';
import { artistLinks } from '../lib/artist-links.js';
import { normalizeTagName } from '../lib/markdown.js';

export const PAGE_SIZE = 24;

// Which page shows each tag category. Creator tags lead to the artist profile.
export const CATEGORY_ROUTES = { source: 'series', character: 'character', creator: 'artist', content: 'tag' };

export function tagHref(category, name) {
  return `/${CATEGORY_ROUTES[category] || 'tag'}/${encodeURIComponent(name)}`;
}

export function artistHref(name) {
  return `/artist/${encodeURIComponent(name)}`;
}

const PUBLIC_IDS = `SELECT i.id FROM ${PUBLIC_IMAGE_FROM} WHERE ${PUBLIC_IMAGE_WHERE}`;

// Images by an artist: credited to them, or carrying one of their active creator tags
const BY_ARTIST = `(c.artist_id = ? OR i.id IN (
  SELECT it.image_id FROM image_tags it
  JOIN artist_tags at ON at.tag_id = it.tag_id
  JOIN tags t ON t.id = it.tag_id
  WHERE at.artist_id = ? AND t.status = 'active'))`;
const BY_TAG = 'i.id IN (SELECT image_id FROM image_tags WHERE tag_id = ?)';

function filterSql({ tagId = null, artistId = null } = {}) {
  if (tagId) return { sql: ` AND ${BY_TAG}`, binds: [tagId] };
  if (artistId) return { sql: ` AND ${BY_ARTIST}`, binds: [artistId, artistId] };
  return { sql: '', binds: [] };
}

// One page of public images (newest first) and the total, for a tag, an artist or all
export async function listImages(env, filter = {}, { limit = PAGE_SIZE, offset = 0 } = {}) {
  const f = filterSql(filter);
  const { results } = await env.DB.prepare(`
    SELECT i.id, i.filename, i.alt_text, i.title, i.width, i.height
    FROM ${PUBLIC_IMAGE_FROM}
    WHERE ${PUBLIC_IMAGE_WHERE}${f.sql}
    ORDER BY i.created_at DESC, i.id DESC
    LIMIT ? OFFSET ?
  `).bind(...f.binds, limit, offset).all();
  const total = await env.DB.prepare(`
    SELECT COUNT(*) AS n FROM ${PUBLIC_IMAGE_FROM} WHERE ${PUBLIC_IMAGE_WHERE}${f.sql}
  `).bind(...f.binds).first('n');
  return { images: results, total: total ?? 0 };
}

const ARTIST_FIELDS = `a.id, a.name, a.display_name, a.bio, a.website_url, a.vgen_handle, a.twitter_handle,
  a.instagram_handle, a.pixiv_id, a.deviantart_username, a.other_links, a.verified`;

// Public artist: the profile columns become `links` (src/lib/artist-links.js)
const RAW_LINK_FIELDS = ['website_url', 'vgen_handle', 'twitter_handle', 'instagram_handle',
  'pixiv_id', 'deviantart_username', 'other_links'];
function publicArtist(row) {
  const out = { ...row, links: artistLinks(row) };
  for (const field of RAW_LINK_FIELDS) delete out[field];
  return out;
}

// An active artist by profile name (case-insensitive), or by one of their
// creator tag names. `canonical` is the name the page should live under.
export async function getArtist(env, name) {
  let row = await env.DB.prepare(`
    SELECT ${ARTIST_FIELDS} FROM artists a WHERE a.name = ? COLLATE NOCASE AND a.status = 'active'
  `).bind(name).first();
  if (!row) {
    row = await env.DB.prepare(`
      SELECT ${ARTIST_FIELDS}
      FROM tags t
      JOIN tag_categories tc ON tc.id = t.category_id
      JOIN artist_tags at ON at.tag_id = t.id
      JOIN artists a ON a.id = at.artist_id
      WHERE tc.name = 'creator' AND LOWER(t.name) = ? AND t.status = 'active' AND a.status = 'active'
      ORDER BY a.id
      LIMIT 1
    `).bind(normalizeTagName(name)).first();
  }
  return row ? { ...publicArtist(row), canonical: row.name } : null;
}

// An active tag of a category by name (tag names are stored as lowercase slugs)
export async function getTag(env, category, name) {
  return (await env.DB.prepare(`
    SELECT t.id, t.name, t.display_name, t.description, tc.name AS category
    FROM tags t JOIN tag_categories tc ON tc.id = t.category_id
    WHERE tc.name = ? AND LOWER(t.name) = ? AND t.status = 'active'
  `).bind(category, normalizeTagName(name)).first()) ?? null;
}

// A creator tag that names no artist profile at all (e.g. its artist row was
// deleted, which removes the artist_tags link). /artist/<name> shows it as a
// plain tag page instead of a dead link. A tag linked to a hidden or deleted
// artist is NOT returned, so a hidden artist's name never shows.
export async function getUnlinkedCreatorTag(env, name) {
  return (await env.DB.prepare(`
    SELECT t.id, t.name, t.display_name, t.description, tc.name AS category
    FROM tags t JOIN tag_categories tc ON tc.id = t.category_id
    WHERE tc.name = 'creator' AND LOWER(t.name) = ? AND t.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM artist_tags at WHERE at.tag_id = t.id)
  `).bind(normalizeTagName(name)).first()) ?? null;
}

// Tags that appear on the same public images, most shared first. For a creator
// tag the link goes to the artist it names (or the tag name, which /artist resolves).
export async function relatedTags(env, filter, categories, { limit = 30 } = {}) {
  const f = filterSql(filter);
  const { results } = await env.DB.prepare(`
    SELECT t.id, t.name, t.display_name, tc.name AS category, COUNT(*) AS shared
    FROM image_tags it
    JOIN tags t ON t.id = it.tag_id
    JOIN tag_categories tc ON tc.id = t.category_id
    WHERE t.status = 'active'
      AND tc.name IN (${categories.map(() => '?').join(', ')})
      AND it.image_id IN (
        SELECT i.id FROM ${PUBLIC_IMAGE_FROM} WHERE ${PUBLIC_IMAGE_WHERE}${f.sql}
      )
      ${filter.tagId ? 'AND t.id != ?' : ''}
    GROUP BY t.id
    ORDER BY shared DESC, COALESCE(t.display_name, t.name) COLLATE NOCASE
    LIMIT ?
  `).bind(...categories, ...f.binds, ...(filter.tagId ? [filter.tagId] : []), limit).all();
  return results.map((t) => ({ ...t, href: tagHref(t.category, t.name) }));
}

// Active artists with at least one public image, for /artists
export async function listArtists(env) {
  const { results } = await env.DB.prepare(`
    WITH pub AS (SELECT i.id, c.artist_id FROM ${PUBLIC_IMAGE_FROM} WHERE ${PUBLIC_IMAGE_WHERE}),
    linked AS (
      SELECT artist_id, id AS image_id FROM pub WHERE artist_id IS NOT NULL
      UNION
      SELECT at.artist_id, it.image_id
      FROM image_tags it
      JOIN artist_tags at ON at.tag_id = it.tag_id
      JOIN tags t ON t.id = it.tag_id
      WHERE t.status = 'active' AND it.image_id IN (SELECT id FROM pub)
    )
    SELECT a.id, a.name, a.display_name, COUNT(DISTINCT l.image_id) AS image_count
    FROM linked l JOIN artists a ON a.id = l.artist_id
    WHERE a.status = 'active'
    GROUP BY a.id
    ORDER BY COALESCE(a.display_name, a.name) COLLATE NOCASE
    LIMIT 1000
  `).all();
  return results.map((a) => ({ ...a, href: artistHref(a.name) }));
}

// Active tags of a category with at least one public image, for /series and /characters
export async function listTags(env, category) {
  const { results } = await env.DB.prepare(`
    SELECT t.id, t.name, t.display_name, COUNT(DISTINCT it.image_id) AS image_count
    FROM tags t
    JOIN tag_categories tc ON tc.id = t.category_id
    JOIN image_tags it ON it.tag_id = t.id
    WHERE tc.name = ? AND t.status = 'active' AND it.image_id IN (${PUBLIC_IDS})
    GROUP BY t.id
    ORDER BY COALESCE(t.display_name, t.name) COLLATE NOCASE
    LIMIT 1000
  `).bind(category).all();
  return results.map((t) => ({ ...t, category, href: tagHref(category, t.name) }));
}

// One public image with its active tags and every credited artist (the credit
// row's artist and the artists of its creator tags), each with their links
export async function getImage(env, id) {
  const image = await env.DB.prepare(`
    SELECT i.id, i.filename, i.alt_text, i.title, i.source, i.license, i.width, i.height, i.created_at,
      c.name AS credit_name, c.url AS credit_url, c.license AS credit_license, c.artist_id AS credit_artist_id
    FROM ${PUBLIC_IMAGE_FROM}
    WHERE i.id = ? AND ${PUBLIC_IMAGE_WHERE}
  `).bind(id).first();
  if (!image) return null;

  const { results: tags } = await env.DB.prepare(`
    SELECT t.name, t.display_name, tc.name AS category
    FROM image_tags it
    JOIN tags t ON t.id = it.tag_id
    JOIN tag_categories tc ON tc.id = t.category_id
    WHERE it.image_id = ? AND t.status = 'active'
    ORDER BY tc.sort_order, COALESCE(t.display_name, t.name) COLLATE NOCASE
  `).bind(id).all();
  image.tags = tags.map((t) => ({ ...t, href: tagHref(t.category, t.name) }));

  const { results: artists } = await env.DB.prepare(`
    SELECT DISTINCT ${ARTIST_FIELDS}
    FROM artists a
    WHERE a.status = 'active' AND (
      a.id = ?
      OR a.id IN (
        SELECT at.artist_id FROM image_tags it
        JOIN artist_tags at ON at.tag_id = it.tag_id
        JOIN tags t ON t.id = it.tag_id
        WHERE it.image_id = ? AND t.status = 'active'
      ))
    ORDER BY COALESCE(a.display_name, a.name) COLLATE NOCASE
  `).bind(image.credit_artist_id ?? -1, id).all();
  image.artists = artists.map((a) => ({ ...publicArtist(a), href: artistHref(a.name) }));
  delete image.credit_artist_id;
  return image;
}
