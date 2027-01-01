// src/gallery/pages.js
// Public profile pages, rendered on the server with no client JavaScript of our
// own (same rules and look as the blog, src/blog/pages.js):
//   /artists              artists with public images
//   /artist/<name>        an artist: bio, credit links, their images
//   /series, /characters  series (source tags) and characters with public images
//   /series/<name>, /character/<name>, /tag/<name>
//                         one tag: description, related tags, its images
//   /image/<id>           one image: full credits, license, tags
//   /guide                the guide for artists (fixed text, src/gallery/guide.js)
// Lists page 24 images at a time (?page=N) and link only resized thumbnails;
// the image page links a screen-sized copy, not the uploaded original (which
// stays reachable at /images/<file>; see src/lib/image-urls.js).

import { escapeHtml } from '../lib/html.js';
import { BODY_TEXT_CSS, DISPLAY_TEXT_CSS, fontHead } from '../lib/fonts.js';
import { WIDTHS, resizedSrc, srcPair } from '../lib/image-urls.js';
import { CONTACT, fileLabel, removalMailto } from '../lib/removal-mail.js';
import {
  PAGE_SIZE, artistHref, getArtist, getImage, getTag, getUnlinkedCreatorTag, listArtists, listImages, listTags, relatedTags, tagHref,
} from './data.js';
import { GUIDE_DESCRIPTION, GUIDE_PATH, GUIDE_STYLES, GUIDE_TITLE, guideBody } from './guide.js';

const SITE_TITLE = '*cute* and *pop*';

// As the blog: no scripts of our own (only Cloudflare Web Analytics), images,
// fonts and styles from this site only, no forms, no framing.
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=UTF-8',
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

// Tag pages by URL segment: which tag category they show and their wording
const TAG_PAGES = {
  series: { category: 'source', label: 'Series', plural: 'series', index: '/series' },
  character: { category: 'character', label: 'Character', plural: 'characters', index: '/characters' },
  tag: { category: 'content', label: 'Tag', plural: 'tags', index: null },
  // a creator tag with no artist profile (see getUnlinkedCreatorTag)
  artist: { category: 'creator', label: 'Artist', plural: 'artists', index: '/artists' },
};

const STYLES = `
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #fff; color: #333; }
  body { ${BODY_TEXT_CSS} font-size: 17px; line-height: 1.8; padding: 1rem; }
  .site .home, h1 { ${DISPLAY_TEXT_CSS} letter-spacing: 0.01em; }
  a { color: #333; }
  a:hover { color: #4ecdc4; }
  .wrap { max-width: 1100px; margin: 0 auto; padding: 1.5rem 0 2rem; }
  .site { display: flex; flex-wrap: wrap; gap: 0.5rem 1.5rem; justify-content: space-between; align-items: baseline; margin-bottom: 2.5rem; }
  .site .home { text-decoration: none; font-size: 1.15rem; }
  .site nav { display: flex; gap: 1rem; font-size: 0.9rem; }
  .site nav a { color: #999; text-decoration: none; }
  .site nav a[aria-current] { color: #333; }
  h1 { font-size: 2rem; line-height: 1.35; margin: 0 0 0.35rem; }
  h2 { font-size: 0.85rem; font-weight: 600; color: #888; text-transform: uppercase; letter-spacing: 0.08em; margin: 2rem 0 0.6rem;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .meta { color: #999; font-size: 0.85rem; margin: 0 0 1rem; }
  .kind { color: #999; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.1em; margin: 0 0 0.2rem;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .bio { max-width: 680px; white-space: pre-line; }
  .links { margin: 0 0 1rem; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 0.95rem; }
  .links a { color: #4ecdc4; text-decoration: none; }
  .links a:hover { text-decoration: underline; }
  .tags { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0 0 0.5rem; padding: 0; list-style: none; }
  .tag {
    display: inline-block; padding: 0.1rem 0.7rem; border-radius: 20px; background: #fff;
    border: 1px solid #eee; border-left: 3px solid #ccc; color: #333; text-decoration: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 0.85rem;
    line-height: 1.7; white-space: nowrap;
  }
  a.tag:hover { color: #333; background: #f7f7f7; }
  .tag .n { color: #aaa; margin-left: 0.35rem; font-size: 0.75rem; }
  .tag[data-category="content"] { border-left-color: #ff6b9d; }
  .tag[data-category="character"] { border-left-color: #4ecdc4; }
  .tag[data-category="creator"] { border-left-color: #95e1d3; }
  .tag[data-category="source"] { border-left-color: #ffa07a; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 0.75rem; list-style: none; padding: 0; margin: 1rem 0; }
  .grid a { display: block; aspect-ratio: 1; background: #f5f5f5; border-radius: 10px; overflow: hidden;
    box-shadow: 0 3px 14px rgba(0,0,0,.1); }
  .grid img { width: 100%; height: 100%; object-fit: contain; display: block; }
  .grid a:hover { box-shadow: 0 4px 20px rgba(0,0,0,.2); }
  figure.art { margin: 0 0 1.25rem; text-align: center; }
  /* Leaves room for the title and the artist credit on the first screen */
  figure.art img { max-width: 100%; max-height: 62vh; width: auto; height: auto; border-radius: 12px;
    box-shadow: 0 6px 30px rgba(0,0,0,.15); background: #f5f5f5; }
  .credits { list-style: none; padding: 0; margin: 0 0 1rem; }
  .credits li { margin: 0 0 0.4rem; }
  .credits .name { font-weight: 600; }
  .facts { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 0.9rem; color: #555; }
  .facts dt { font-weight: 600; color: #888; float: left; clear: left; width: 6.5rem; }
  .facts dd { margin: 0 0 0.35rem 6.5rem; }
  .facts a { color: #4ecdc4; }
  .empty { color: #999; font-size: 0.9rem; }
  .pager { display: flex; justify-content: space-between; font-size: 0.85rem; margin-top: 1rem; }
  .pager a { color: #999; text-decoration: none; }
  .note { color: #888; font-size: 0.85rem; }
  .note a { color: #4ecdc4; }
  footer { margin-top: 4rem; text-align: center; font-size: 0.75rem; color: #999; }
  footer a { color: #999; text-decoration: none; }
${GUIDE_STYLES}`;

function layout({ url, title, description = '', path, section = '', ogImage = '', body, status = 200 }) {
  const canonical = `${url.origin}${path}`;
  const navLink = (href, label) => `<a href="${href}"${section === href ? ' aria-current="page"' : ''}>${label}</a>`;
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  ${description ? `<meta name="description" content="${escapeHtml(description)}">` : ''}
  <meta name="robots" content="noai, noimageai">
  ${status === 200 ? `<link rel="canonical" href="${escapeHtml(canonical)}">` : ''}
  <meta property="og:site_name" content="${escapeHtml(SITE_TITLE)}">
  <meta property="og:title" content="${escapeHtml(title)}">
  ${description ? `<meta property="og:description" content="${escapeHtml(description)}">` : ''}
  ${ogImage ? `<meta property="og:image" content="${escapeHtml(ogImage)}">` : ''}
  <link rel="icon" type="image/x-icon" href="/favicon.ico">
  ${fontHead({ display: true })}
  <style>${STYLES}</style>
</head>
<body>
  <div class="wrap">
    <header class="site">
      <a class="home" href="/">${escapeHtml(SITE_TITLE)}</a>
      <nav>${navLink('/artists', 'artists')}${navLink('/series', 'series')}${navLink('/characters', 'characters')}<a href="/blog">blog</a></nav>
    </header>
    ${body}
    <footer>
      <a href="/">random image</a> · <a href="/artists">artists</a> · <a href="/series">series</a> ·
      <a href="/characters">characters</a> · <a href="/blog">blog</a> · <a href="${GUIDE_PATH}">for artists</a> ·
      <a href="mailto:${CONTACT}">contact</a> ·
      <a href="https://github.com/araragi-lacking-branding/poptocute-images" rel="noopener noreferrer">GitHub</a>
    </footer>
  </div>
</body>
</html>`;
  const cache = status === 200 ? 'public, max-age=60' : status >= 500 ? 'no-store' : 'public, max-age=30';
  return new Response(html, { status, headers: { ...PAGE_HEADERS, 'Cache-Control': cache } });
}

function notFound(url, what = 'page') {
  const why = what === 'page'
    ? "There's no page at this address. The link may be old, or mistyped."
    : `That ${escapeHtml(what)} doesn't exist (or isn't public).`;
  return layout({
    url, path: url.pathname, status: 404, title: `not found · ${SITE_TITLE}`,
    body: `<h1>Nothing here</h1><p class="empty">${why}</p>
      <p class="links"><a href="/">see a random image →</a></p>`,
  });
}

function serverError(url) {
  return layout({
    url, path: url.pathname, status: 500, title: `error · ${SITE_TITLE}`,
    body: `<h1>Something went wrong</h1><p class="empty">That's on our side, not yours. Please try again in a moment.</p>
      <p class="links"><a href="/">see a random image →</a></p>`,
  });
}

// The site's own error pages, for every address with no page of its own
// (src/index.js). Same look and CSP as these pages, and no database reads, so
// bots probing random addresses cost nothing extra.
export function notFoundPage(url, what = 'page') {
  return notFound(url, what);
}

export function errorPage(url) {
  return serverError(url);
}

const safeHttp = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const label = (x) => x.display_name || x.name;
// First n characters (not UTF-16 units, so emoji and rare kanji aren't split)
const clip = (text, n = 160) => Array.from(String(text)).slice(0, n).join('');

function imageAlt(img, fallback) {
  return img.alt_text || img.title || fallback;
}

function imageGrid(images, { alt }) {
  if (!images.length) return '<p class="empty">No public images yet.</p>';
  return `<ul class="grid">${images.map((img) => {
    const { src, srcset } = srcPair(img.filename, WIDTHS.thumb, WIDTHS.thumb2x);
    const size = img.width > 0 && img.height > 0 ? ` width="${Number(img.width)}" height="${Number(img.height)}"` : '';
    return `<li><a href="/image/${Number(img.id)}"><img src="${escapeHtml(src)}" srcset="${escapeHtml(srcset)}" sizes="(max-width: 600px) 50vw, 200px"${size} alt="${escapeHtml(imageAlt(img, alt))}" loading="lazy" decoding="async"></a></li>`;
  }).join('')}</ul>`;
}

function tagList(tags, { counts = false } = {}) {
  if (!tags.length) return '';
  return `<ul class="tags">${tags.map((t) =>
    `<li><a class="tag" data-category="${escapeHtml(t.category)}" href="${escapeHtml(t.href)}">${escapeHtml(label(t))}${counts ? `<span class="n">${Number(t.image_count ?? t.shared ?? 0)}</span>` : ''}</a></li>`).join('')}</ul>`;
}

// An artist's credit links (from src/lib/artist-links.js; checked again here)
function linkList(links, { inline = false } = {}) {
  const shown = links.map((l) => ({ ...l, url: safeHttp(l.url) })).filter((l) => l.url);
  if (!shown.length) return '';
  const el = inline ? 'span' : 'p';
  return `<${el} class="links">→ ${shown.map((l) => `<a href="${escapeHtml(l.url)}" rel="noopener noreferrer">${escapeHtml(l.label)}</a>`).join(' · ')}</${el}>`;
}

function pageNumber(url) {
  const raw = url.searchParams.get('page');
  if (raw === null) return 1;
  return /^\d{1,4}$/.test(raw) && Number(raw) >= 1 ? Number(raw) : null;
}

function pager(path, pageNo, total) {
  const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (last === 1) return '';
  const href = (n) => (n === 1 ? path : `${path}?page=${n}`);
  return `<nav class="pager">
    <span>${pageNo > 1 ? `<a href="${escapeHtml(href(pageNo - 1))}">← newer</a>` : ''}</span>
    <span class="note">page ${pageNo} of ${last}</span>
    <span>${pageNo < last ? `<a href="${escapeHtml(href(pageNo + 1))}">older →</a>` : ''}</span>
  </nav>`;
}

function redirect(url, path) {
  const target = new URL(path, url.origin);
  if (url.searchParams.get('page')) target.searchParams.set('page', url.searchParams.get('page'));
  return Response.redirect(target.toString(), 301);
}

function ogImageFor(url, image) {
  return image ? `${url.origin}${resizedSrc(image.filename, WIDTHS.social)}` : '';
}

// ---------- pages ----------

async function artistsIndex(env, url) {
  const artists = await listArtists(env);
  return layout({
    url, path: '/artists', section: '/artists', title: `artists · ${SITE_TITLE}`,
    description: 'The artists whose work is on cutetopop.com, with links to their own pages.',
    body: `<h1>artists</h1>
      <p class="meta">everyone whose work is on the site · tap a name for their profile and links</p>
      ${artists.length ? tagList(artists.map((a) => ({ ...a, category: 'creator' })), { counts: true }) : '<p class="empty">No artists yet.</p>'}`,
  });
}

async function tagIndex(env, url, kind) {
  const spec = TAG_PAGES[kind];
  const tags = await listTags(env, spec.category);
  return layout({
    url, path: spec.index, section: spec.index, title: `${spec.plural} · ${SITE_TITLE}`,
    description: `The ${spec.plural} with images on cutetopop.com.`,
    body: `<h1>${escapeHtml(spec.plural)}</h1>
      <p class="meta">${kind === 'series' ? `${tags.length} series` : plural(tags.length, 'character')} with images on the site</p>
      ${tags.length ? tagList(tags, { counts: true }) : '<p class="empty">Nothing here yet.</p>'}`,
  });
}

async function artistPage(env, url, name) {
  const artist = await getArtist(env, name);
  if (!artist) {
    const tag = await getUnlinkedCreatorTag(env, name);
    return tag ? tagPage(env, url, 'artist', name, tag) : notFound(url, 'artist');
  }
  if (artist.canonical !== name) return redirect(url, artistHref(artist.canonical));
  const pageNo = pageNumber(url);
  if (!pageNo) return notFound(url);
  const filter = { artistId: artist.id };
  const { images, total } = await listImages(env, filter, { offset: (pageNo - 1) * PAGE_SIZE });
  if (!images.length && pageNo > 1) return notFound(url);
  const related = pageNo === 1 ? await relatedTags(env, filter, ['source', 'character']) : [];
  const shown = label(artist);
  const path = artistHref(artist.canonical);
  return layout({
    url, path, section: '/artists', title: `${shown} · ${SITE_TITLE}`,
    description: artist.bio ? clip(artist.bio) : `Work by ${shown} on cutetopop.com, with links to their own pages.`,
    ogImage: ogImageFor(url, images[0]),
    body: `<p class="kind">Artist</p>
      <h1>${escapeHtml(shown)}</h1>
      ${linkList(artist.links)}
      ${artist.bio ? `<p class="bio">${escapeHtml(artist.bio)}</p>` : ''}
      <p class="meta">${plural(total, 'image')} on the site</p>
      ${related.length ? `<h2>Series and characters</h2>${tagList(related)}` : ''}
      <h2>Work</h2>
      ${imageGrid(images, { alt: `Artwork by ${shown}` })}
      ${pager(path, pageNo, total)}
      <p class="note">Are you ${escapeHtml(shown)}? To change how you're credited, or to have your work removed,
        <a href="mailto:${CONTACT}?subject=${encodeURIComponent(`Artist profile: ${shown}`)}">write to us</a>.</p>`,
  });
}

async function tagPage(env, url, kind, name, found = null) {
  const spec = TAG_PAGES[kind];
  const tag = found ?? await getTag(env, spec.category, name);
  if (!tag) return notFound(url, spec.label.toLowerCase());
  if (tag.name !== name) return redirect(url, tagHref(tag.category, tag.name));
  const pageNo = pageNumber(url);
  if (!pageNo) return notFound(url);
  const filter = { tagId: tag.id };
  const { images, total } = await listImages(env, filter, { offset: (pageNo - 1) * PAGE_SIZE });
  if (!images.length && pageNo > 1) return notFound(url);
  const otherCats = ['source', 'character', 'creator'].filter((c) => c !== spec.category);
  const related = pageNo === 1 ? await relatedTags(env, filter, otherCats) : [];
  const shown = label(tag);
  const path = tagHref(tag.category, tag.name);
  return layout({
    url, path, section: spec.index || '', title: `${shown} · ${SITE_TITLE}`,
    description: tag.description ? clip(tag.description) : `${spec.label}: ${shown}, on cutetopop.com.`,
    ogImage: ogImageFor(url, images[0]),
    body: `<p class="kind">${escapeHtml(spec.label)}</p>
      <h1>${escapeHtml(shown)}</h1>
      ${tag.description ? `<p class="bio">${escapeHtml(tag.description)}</p>` : ''}
      <p class="meta">${plural(total, 'image')} on the site</p>
      ${related.length ? `<h2>Related</h2>${tagList(related)}` : ''}
      <h2>Images</h2>
      ${imageGrid(images, { alt: shown })}
      ${pager(path, pageNo, total)}`,
  });
}

async function imagePage(env, url, id) {
  const image = await getImage(env, id);
  if (!image) return notFound(url, 'image');
  const names = image.artists.map(label);
  const title = image.title || (names.length ? `Artwork by ${names.join(', ')}` : `Image ${image.id}`);
  const alt = imageAlt(image, title);
  const { src, srcset } = srcPair(image.filename, WIDTHS.page, WIDTHS.page2x);
  const size = image.width > 0 && image.height > 0 ? ` width="${Number(image.width)}" height="${Number(image.height)}"` : '';

  let credits;
  if (image.artists.length) {
    credits = `<ul class="credits">${image.artists.map((a) => `<li>
      <a class="name" href="${escapeHtml(a.href)}">${escapeHtml(label(a))}</a>
      ${linkList(a.links, { inline: true })}
    </li>`).join('')}</ul>`;
  } else if (image.credit_name && image.credit_name !== 'Unknown') {
    const link = safeHttp(image.credit_url);
    credits = `<ul class="credits"><li><span class="name">${link
      ? `<a href="${escapeHtml(link)}" rel="noopener noreferrer">${escapeHtml(image.credit_name)}</a>`
      : escapeHtml(image.credit_name)}</span></li></ul>`;
  } else {
    credits = `<p class="note">Unknown artist. Know who made this?
      <a href="mailto:${CONTACT}?subject=${encodeURIComponent(`Artist attribution: image ${image.id}`)}">Help us credit them</a>.</p>`;
  }

  const license = image.license || image.credit_license;
  const source = safeHttp(image.source);
  const facts = [
    license ? `<dt>License</dt><dd>${escapeHtml(license)}</dd>` : '',
    source ? `<dt>Original</dt><dd><a href="${escapeHtml(source)}" rel="noopener noreferrer">where it was first posted</a></dd>` : '',
    image.width && image.height ? `<dt>Size</dt><dd>${Number(image.width)} × ${Number(image.height)}</dd>` : '',
  ].join('');

  return layout({
    url, path: `/image/${image.id}`, title: `${title} · ${SITE_TITLE}`,
    description: names.length ? `Art by ${names.join(', ')}, credited on cutetopop.com.` : 'Art on cutetopop.com.',
    ogImage: ogImageFor(url, image),
    body: `<figure class="art"><img src="${escapeHtml(src)}" srcset="${escapeHtml(srcset)}" sizes="(max-width: 1100px) 100vw, 1100px"${size} alt="${escapeHtml(alt)}"></figure>
      <h1>${escapeHtml(title)}</h1>
      <h2>${image.artists.length > 1 ? 'Artists' : 'Artist'}</h2>
      ${credits}
      ${image.tags.length ? `<h2>Tags</h2>${tagList(image.tags)}` : ''}
      ${facts ? `<h2>Details</h2><dl class="facts">${facts}</dl>` : ''}
      <p class="note">Is this your work, or is the credit wrong?
        <a href="mailto:${CONTACT}?subject=${encodeURIComponent(`About image ${image.id}`)}">Write to us</a>.</p>
      <p class="note">Want this image taken down? <a href="${escapeHtml(removalMailto(image))}">Request removal</a>: it opens an
        email with the file name filled in. You don't have to be the owner or give a reason, and we act on every request.
        No mail app? Write to ${CONTACT} about file <code>${escapeHtml(fileLabel(image.filename))}</code>.</p>`,
  });
}

// ---------- router ----------

const INDEX = /^\/(artists|series|characters)\/?$/;
const ITEM = /^\/(artist|series|character|tag|image)\/([^/]+)\/?$/;

const GUIDE = /^\/guide\/?$/;

export function isGalleryPath(pathname) {
  return INDEX.test(pathname) || ITEM.test(pathname) || GUIDE.test(pathname);
}

function guidePage(url) {
  return layout({
    url, title: `${GUIDE_TITLE} · ${SITE_TITLE}`, description: GUIDE_DESCRIPTION,
    path: GUIDE_PATH, body: guideBody(),
  });
}

export async function handleGalleryRequest(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  try {
    if (GUIDE.test(url.pathname)) return guidePage(url);
    const index = url.pathname.match(INDEX);
    if (index) {
      return index[1] === 'artists' ? await artistsIndex(env, url) : await tagIndex(env, url, index[1] === 'series' ? 'series' : 'character');
    }
    const [, kind, raw] = url.pathname.match(ITEM);
    if (kind === 'image') {
      return /^\d{1,9}$/.test(raw) ? await imagePage(env, url, Number(raw)) : notFound(url, 'image');
    }
    let name;
    try { name = decodeURIComponent(raw); } catch { return notFound(url); }
    if (!name || name.length > 200) return notFound(url);
    return kind === 'artist' ? await artistPage(env, url, name) : await tagPage(env, url, kind, name);
  } catch (error) {
    console.error('Gallery page error:', error);
    return serverError(url);
  }
}
