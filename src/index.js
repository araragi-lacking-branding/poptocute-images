import { handleAdminRequest } from './admin/routes.js';
import { syncKVCache } from './admin/sync.js';
import { validateMetadata, backfillMetadata } from './admin/metadata-sync.js';
import { getRandomImage } from './handlers/random.js';
import { verifyAccessRequest } from './lib/access.js';
import { handleBlogRequest } from './blog/pages.js';
import { errorPage, handleGalleryRequest, isGalleryPath, notFoundPage } from './gallery/pages.js';
import { isCrossSiteWrite, withAdminHeaders } from './lib/request-guards.js';
import { escapeHtml } from './lib/html.js';
import { CATEGORY_ROUTES } from './gallery/data.js';
import { artistLinks } from './lib/artist-links.js';
import { BODY_TEXT_CSS, fontHead } from './lib/fonts.js';
import { REMOVAL_TEMPLATE } from './lib/removal-mail.js';
import { PUBLIC_IMAGE_FROM, PUBLIC_IMAGE_WHERE, isImageKey, isImagePublic } from './lib/visibility.js';

// src/index.js - Worker with Image Transformations via fetch
export default {
  async fetch(request, env, _ctx) {
    const url = new URL(request.url);
    try {
      return await route(request, env, url);
    } catch (error) {
      // Without this, visitors would see Cloudflare's own "Error 1101" page
      console.error('Unhandled error:', error);
      return failureResponse(request, url);
    }
  },

  /**
   * Scheduled event handler for Cron Triggers
   * Runs daily at 3 AM UTC
   * - Syncs KV cache with D1 data
   * - Validates metadata completeness
   * - Auto-backfills missing metadata (small batches)
   */
  async scheduled(event, env, _ctx) {
    console.log('Scheduled maintenance triggered at', new Date().toISOString());

    try {
      // 1. Sync KV cache with D1 data
      const syncResult = await syncKVCache(env);
      console.log(`✅ KV sync completed: ${syncResult.count} images synced at ${syncResult.timestamp}`);

      // 2. Validate metadata completeness
      const validation = await validateMetadata(env);
      console.log(`📊 Metadata validation: ${validation.needsBackfill} images need backfill`);
      console.log(`   - Dimensions: ${validation.coverage.dimensions}`);
      console.log(`   - Format: ${validation.coverage.format}`);
      console.log(`   - Color Space: ${validation.coverage.colorSpace}`);

      // 3. Auto-backfill all images missing metadata
      if (validation.needsBackfill > 0) {
        console.log(`🔄 Starting metadata backfill for ${validation.needsBackfill} images...`);
        const backfillResult = await backfillMetadata(env, {
          dryRun: false,
          limit: undefined, // No limit - process all missing metadata
          forceAll: false
        });
        console.log(`✅ Backfill completed: ${backfillResult.updated} images updated`);

        if (backfillResult.failed > 0) {
          console.warn(`⚠️  ${backfillResult.failed} images failed to process`);
        }
      }

    } catch (error) {
      console.error('❌ Scheduled maintenance failed:', error);
      // Don't throw - we don't want to mark the scheduled event as failed
    }
  }
};

// ============================================
// ERROR RESPONSES
// ============================================

// A browser opening an address gets the site's own page; image tags, scripts
// and bots get short plain text (cheap for bots probing random addresses).
// Vary: Accept keeps a cached plain answer from being shown to a browser tab.
function wantsPage(request) {
  return (request.headers.get('Accept') || '').includes('text/html');
}

function notFoundResponse(request, url, { what = 'page', text = 'Not Found' } = {}) {
  const res = wantsPage(request)
    ? notFoundPage(url, what)
    : new Response(text, {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=UTF-8', 'Cache-Control': 'public, max-age=60' },
    });
  res.headers.set('Vary', 'Accept');
  return res;
}

function failureResponse(request, url) {
  const noStore = { 'Cache-Control': 'no-store' };
  if (url.pathname.startsWith('/api/')) {
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500, headers: { 'Content-Type': 'application/json', ...noStore },
    });
  }
  if (wantsPage(request) && !url.pathname.startsWith('/admin')) {
    return errorPage(url);
  }
  return new Response('Internal Server Error', { status: 500, headers: { 'Content-Type': 'text/plain', ...noStore } });
}

// ============================================
// ROUTING
// ============================================

async function route(request, env, url) {
    // www is an alias: send visitors to the bare domain (path and query kept)
    if (url.hostname === 'www.cutetopop.com') {
      url.hostname = 'cutetopop.com';
      return Response.redirect(url.toString(), 301);
    }

    // Fast path: Block aggressive polling bot (check first for early return)
    const userAgent = request.headers.get('User-Agent') || '';
    if (userAgent.includes('curly')) {
      // Not logged: the bot sends ~12,000 requests a day, and the old log line
      // stored each request's IP address (minimal tracking, see README)
      return new Response('Rate limit exceeded. Please reduce request frequency.', { 
        status: 429,
        headers: {
          'Retry-After': '300',
          'Content-Type': 'text/plain'
        }
      });
    }
    
    // Admin routes and admin API routes: require a valid Cloudflare Access token
    if (url.pathname.startsWith('/admin') || url.pathname.startsWith('/api/admin/')) {
      const access = await verifyAccessRequest(request, env, url);
      if (!access.ok) {
        console.warn(`[ACCESS DENIED] ${url.hostname}${url.pathname} | ${access.reason}`);
        return new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain' } });
      }
      // Writes must come from this site's own admin pages (CSRF, src/lib/request-guards.js)
      if (isCrossSiteWrite(request, env, url)) {
        console.warn(`[CROSS-SITE WRITE BLOCKED] ${request.method} ${url.pathname}`);
        return new Response('Forbidden: cross-site request', { status: 403, headers: { 'Content-Type': 'text/plain' } });
      }
      return withAdminHeaders(await handleAdminRequest(request, env, url));
    }

    // Public API Routes
    if (url.pathname.startsWith('/api/')) {
      return handleAPI(request, env, url);
    }

    // Retired 2026-12-04 (see imagesListRetired)
    if (url.pathname === '/images.json') {
      return imagesListRetired();
    }

    // Public profile pages: artists, series, characters, tags, single images
    // (src/gallery/pages.js, server-rendered like the blog)
    if (isGalleryPath(url.pathname)) {
      return handleGalleryRequest(request, env, url);
    }

    // Blog: public, server-rendered pages (src/blog/pages.js)
    if (url.pathname === '/blog' || url.pathname.startsWith('/blog/')) {
      return handleBlogRequest(request, env, url);
    }

    // Root path
    if (url.pathname === '/') {
      return serveMainPage(env);
    }

    // Serve images from R2
    // Support /cdn-cgi/image/ paths for Cloudflare Image Resizing
    if (url.pathname.startsWith('/images/') || url.pathname.includes('/cdn-cgi/image/')) {
      return servePublicImage(request, env, url);
    }

    // Static files in public/ are normally served before the Worker runs; this
    // catches the rest (trailing-slash redirects and the like). Anything still
    // unmatched gets the site's own "not found" page.
    if (env.ASSETS) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return asset;
    }
    return notFoundResponse(request, url);
}

// ============================================
// IMAGE FILES (R2)
// ============================================

// Serve an image file only while the image is public (src/lib/visibility.js).
// Hidden, deleted or taken-down images answer 404, the same as a missing file,
// so a takedown also stops direct links. Admin pages read every image through
// /api/admin/files/ instead.
async function servePublicImage(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  // /images/abc.png, or /cdn-cgi/image/format=webp/images/abc.png (Image Resizing)
  const match = url.pathname.match(/\/(images\/[^/]+)$/);
  const key = match ? match[1] : null;
  // A removed image's link opened in a tab gets the site page; <img> loads get text
  const notFound = () => notFoundResponse(request, url, { what: 'image', text: 'Image not found' });
  if (!isImageKey(key)) return notFound();

  try {
    if (!(await isImagePublic(env, key))) return notFound();
    const object = await env.IMAGES.get(key);
    if (!object) return notFound();
    const type = object.httpMetadata?.contentType || '';
    return new Response(object.body, {
      headers: {
        'Content-Type': /^image\/(jpeg|png|gif|webp|avif)$/.test(type) ? type : 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        // Opt-out signal for AI training on the image (honoured by some crawlers;
        // the main one is the Cloudflare-managed robots.txt, see README)
        'X-Robots-Tag': 'noai, noimageai',
        // A day, not a year: after a takedown, browsers re-check within a day
        'Cache-Control': 'public, max-age=86400'
      }
    });
  } catch (error) {
    console.error('Image serve error:', error);
    return new Response('Error loading image', { status: 500, headers: { 'Content-Type': 'text/plain' } });
  }
}

// ============================================
// RETIRED: /images.json
// ============================================

// /images.json used to return every public filename in one response, with no
// credits: an easy way to copy the whole collection and drop the artists'
// names on the way. Nothing on the site used it. It now answers 410 Gone and
// points to the paged, credited list and the profile pages instead.
function imagesListRetired() {
  return new Response(JSON.stringify({
    error: 'Gone: /images.json was retired on 2026-12-04',
    use_instead: [`/api/images?limit=${IMAGE_LIST_MAX}&offset=0`, '/artists', '/series', '/characters'],
  }), {
    status: 410,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
  });
}

// ============================================
// PUBLIC API HANDLERS
// ============================================

async function handleAPI(request, env, url) {
  const path = url.pathname.replace('/api', '');
  
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    switch (path) {
      case '/random':
        return await getRandomImage(env, corsHeaders);
      
      case '/images':
        return await getImages(env, url.searchParams, corsHeaders);
      
      case '/stats':
        return await getStats(env, corsHeaders);
      
      case '/artists':
        return await getPublicArtists(env, url.searchParams, corsHeaders);
      
      default: {
        // Check for /artists/:id pattern
        const artistMatch = path.match(/^\/artists\/(\d+)$/);
        if (artistMatch) {
          const artistId = parseInt(artistMatch[1]);
          return await getPublicArtist(env, artistId, corsHeaders);
        }

        return new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }
  } catch (error) {
    console.error('API Error:', error);
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
}

// limit in 1..maxLimit, offset >= 0; anything else (negative, text) falls back to the default
export function pageParams(params, defaultLimit, maxLimit = 100) {
  const toInt = (v) => (/^\d{1,6}$/.test(v ?? '') ? Number(v) : null);
  const limit = Math.min(Math.max(toInt(params.get('limit')) ?? defaultLimit, 1), maxLimit);
  const offset = toInt(params.get('offset')) ?? 0;
  return { limit, offset };
}

// The image list pages no faster than the gallery does (24 a page), so the API
// is no easier to copy the whole collection through than the site itself.
// (Not exported: workerd only accepts functions and handlers as named exports
// of the Worker's main module.)
const IMAGE_LIST_MAX = 24;

async function getImages(env, params, corsHeaders) {
  const { limit, offset } = pageParams(params, 20, IMAGE_LIST_MAX);

  try {
    const results = await env.DB.prepare(`
      SELECT 
        i.id,
        i.filename,
        i.alt_text,
        i.status,
        i.created_at,
        c.name AS credit_name,
        c.artist_id,
        a.name AS artist_name,
        a.display_name AS artist_display_name,
        a.avatar_url AS artist_avatar,
        a.verified AS artist_verified
      FROM ${PUBLIC_IMAGE_FROM}
      WHERE ${PUBLIC_IMAGE_WHERE}
      ORDER BY i.created_at DESC, i.id DESC
      LIMIT ? OFFSET ?
    `).bind(limit, offset).all();

    return new Response(JSON.stringify({
      images: results.results,
      count: results.results.length,
      limit,
      offset
    }), {
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300' // Cache for 5 minutes
      }
    });
  } catch (error) {
    console.error('Error fetching images:', error);
    throw error;
  }
}

async function getStats(env, corsHeaders) {
  try {
    // Count only eligible images (active, not hidden by tags/artists)
    const imageCount = await env.DB.prepare(`
      SELECT COUNT(*) as count
      FROM ${PUBLIC_IMAGE_FROM}
      WHERE ${PUBLIC_IMAGE_WHERE}
    `).first();

    const tagCount = await env.DB.prepare(
      `SELECT COUNT(*) as count FROM tags WHERE status = 'active'`
    ).first();

    const creditCount = await env.DB.prepare(
      `SELECT COUNT(*) as count FROM credits WHERE id != 1`
    ).first();

    const artistCount = await env.DB.prepare(
      `SELECT COUNT(*) as count FROM artists WHERE status = 'active'`
    ).first();

    return new Response(JSON.stringify({
      total_images: imageCount.count,
      total_tags: tagCount.count,
      credited_artists: creditCount.count,
      total_artists: artistCount.count
    }), {
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=600' // Cache for 10 minutes
      }
    });
  } catch (error) {
    console.error('Error fetching stats:', error);
    throw error;
  }
}

// ============================================
// PUBLIC ARTIST API HANDLERS
// ============================================

// Public artist rows carry `links`, the credit links built by src/lib/artist-links.js
// (other_links is only read to build them)
function withLinks(artist) {
  const out = { ...artist, links: artistLinks(artist) };
  delete out.other_links;
  return out;
}

async function getPublicArtists(env, searchParams, corsHeaders) {
  try {
    const featured = searchParams.get('featured');
    const { limit, offset } = pageParams(searchParams, 50);

    let query = `
      SELECT 
        a.id,
        a.name,
        a.display_name,
        a.bio,
        a.avatar_url,
        a.website_url,
        a.twitter_handle,
        a.instagram_handle,
        a.pixiv_id,
        a.deviantart_username,
        a.vgen_handle,
        a.other_links,
        a.verified,
        a.featured,
        COUNT(DISTINCT i.id) AS images_count
      FROM artists a
      LEFT JOIN credits c ON a.id = c.artist_id
      LEFT JOIN images i ON c.id = i.credit_id AND i.status = 'active'
    `;

    const params = [];
    // Hidden or deleted artists are not public
    query += ` WHERE a.status = 'active'`;
    if (featured === 'true') {
      query += ' AND a.featured = 1';
    }

    query += `
      GROUP BY a.id
      ORDER BY a.featured DESC, images_count DESC, a.name ASC
      LIMIT ? OFFSET ?
    `;
    params.push(limit, offset);

    const result = await env.DB.prepare(query).bind(...params).all();

    return new Response(JSON.stringify({
      artists: result.results.map(withLinks),
      count: result.results.length,
      limit,
      offset
    }), {
      headers: { 
        ...corsHeaders, 
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=1800' // Cache for 30 minutes
      }
    });
  } catch (error) {
    console.error('Error fetching artists:', error);
    return new Response(JSON.stringify({ error: 'Failed to fetch artists' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
}

async function getPublicArtist(env, artistId, corsHeaders) {
  try {
    const artist = await env.DB.prepare(`
      SELECT 
        a.id,
        a.name,
        a.display_name,
        a.bio,
        a.avatar_url,
        a.website_url,
        a.twitter_handle,
        a.instagram_handle,
        a.pixiv_id,
        a.deviantart_username,
        a.vgen_handle,
        a.other_links,
        a.verified,
        a.featured,
        COUNT(DISTINCT c.id) AS credits_count,
        COUNT(DISTINCT i.id) AS images_count
      FROM artists a
      LEFT JOIN credits c ON a.id = c.artist_id
      LEFT JOIN images i ON c.id = i.credit_id AND i.status = 'active'
      WHERE a.id = ? AND a.status = 'active'
      GROUP BY a.id
    `).bind(artistId).first();

    if (!artist) {
      return new Response(JSON.stringify({ error: 'Artist not found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Get associated creator tags
    const tags = await env.DB.prepare(`
      SELECT t.id, t.name, t.display_name
      FROM artist_tags at
      JOIN tags t ON at.tag_id = t.id
      WHERE at.artist_id = ? AND t.status = 'active'
    `).bind(artistId).all();

    // Get sample images (only ones that are public: no hidden tags)
    const images = await env.DB.prepare(`
      SELECT
        i.id,
        i.filename,
        i.alt_text,
        i.width,
        i.height
      FROM ${PUBLIC_IMAGE_FROM}
      WHERE c.artist_id = ? AND ${PUBLIC_IMAGE_WHERE}
      ORDER BY i.created_at DESC
      LIMIT 12
    `).bind(artistId).all();

    return new Response(JSON.stringify({
      ...withLinks(artist),
      creator_tags: tags.results,
      sample_images: images.results
    }), {
      headers: { 
        ...corsHeaders, 
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=1800' // Cache for 30 minutes
      }
    });
  } catch (error) {
    console.error('Error fetching artist:', error);
    return new Response(JSON.stringify({ error: 'Failed to fetch artist' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
}

// ============================================
// HTML PAGE WITH SSR
// ============================================

async function serveMainPage(env) {
  // SSR: Fetch initial image data during HTML generation for better LCP
  // This eliminates the client-side API call delay
  let initialImageData = null;
  let preloadLink = '';
  
  try {
    // getRandomImage returns a Response object, so we need to extract the JSON
    const response = await getRandomImage(env, {});
    const responseText = await response.text();
    initialImageData = JSON.parse(responseText);
    
    // Generate preload hint for the LCP image
    if (initialImageData?.urls?.optimized) {
      // Use responsive preload with imagesrcset for better performance
      // sizes reflects actual viewport usage: 95vw on mobile, 90vw tablet, 85vw desktop (with max-width constraints)
      preloadLink = `<link rel="preload" as="image" href="${escapeHtml(initialImageData.urls.optimized)}" imagesrcset="${escapeHtml(initialImageData.urls.mobile)} 640w, ${escapeHtml(initialImageData.urls.tablet)} 1024w, ${escapeHtml(initialImageData.urls.desktop)} 1920w" imagesizes="(max-width: 768px) 95vw, (max-width: 1200px) 90vw, 85vw" fetchpriority="high">`;
    } else if (initialImageData?.filename) {
      const imagePath = initialImageData.filename.startsWith('images/')
        ? `/${initialImageData.filename}`
        : `/images/${initialImageData.filename}`;
      preloadLink = `<link rel="preload" as="image" href="${escapeHtml(imagePath)}" fetchpriority="high">`;
    }
  } catch (error) {
    console.error('SSR image fetch failed, will fallback to client-side:', error);
    // Graceful degradation - page will work, just slower LCP
  }
  
  return new Response(`
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>*cute* and *pop*</title>
      <link rel="icon" type="image/x-icon" href="favicon.ico">
      <link rel="preconnect" href="https://cutetopop.com">
      ${preloadLink}
      ${fontHead()}
      <style>
        * {
          box-sizing: border-box;
        }

        html, body {
          height: 100%;
          margin: 0;
          ${BODY_TEXT_CSS}
          background: #fff;
          overflow-y: auto;
        }

        /* The page fits the window: the footer (artist credit, links) takes its
           natural height and the image gets all the space that is left, so there
           is no scrolling on any normal screen. dvh follows mobile browser bars. */
        body {
          display: flex;
          flex-direction: column;
          height: 100vh;
          height: 100dvh;
          padding: 1rem;
        }

        .main-content {
          flex: 1 1 0;
          /* Very short windows: keep the image usable and let the page scroll */
          min-height: 220px;
          display: flex;
          justify-content: center;
          align-items: center;
          /* Lets the image box size itself against this area (cqw/cqh units) */
          container-type: size;
        }

        .footer-content {
          flex: none;
          padding-top: 0.75rem;
        }

        /* The box takes the image's own shape (--ar = width / height, set from
           the image data) and is the largest such box that fits the area, so the
           tag overlay lines up with the picture's edges. It never grows past the
           image's own width (--iw): enlarging a small image only blurs it. */
        .image-container {
          --ar: 1.3333;
          position: relative;
          aspect-ratio: var(--ar);
          /* Fallback for browsers without container units */
          width: 100%;
          max-width: min(1200px, var(--iw, 1200px));
          max-height: 100%;
          width: min(100cqw, 100cqh * var(--ar), 1200px, var(--iw, 1200px));
          background: #f5f5f5;
          border-radius: 12px;
          overflow: hidden;
          box-shadow: 0 6px 30px rgba(0,0,0,.15);
          /* Touch: no text selection or grey flash on long-press/tap, and no
             double-tap zoom delay (pinch zoom still works) */
          -webkit-user-select: none;
          user-select: none;
          -webkit-tap-highlight-color: transparent;
          touch-action: manipulation;
        }

        #randomImage {
          width: 100%;
          height: 100%;
          object-fit: contain;
          opacity: 0;
          transition: opacity 0.3s ease-out;
          display: block;
        }

        #randomImage.loaded {
          opacity: 1;
        }

        /* Touch screens: a small button that shows the tags (tapping the image
           does the same); hidden while the tags are showing */
        .tags-toggle {
          display: none;
          position: absolute;
          right: 0.6rem;
          bottom: 0.6rem;
          padding: 0.35rem 0.8rem;
          border: none;
          border-radius: 20px;
          background: rgba(255, 255, 255, 0.85);
          color: #333;
          font-size: 0.8rem;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          box-shadow: 0 2px 6px rgba(0,0,0,0.2);
          cursor: pointer;
        }

        @media (hover: none) {
          .tags-toggle { display: block; }
          .tag-overlay.visible ~ .tags-toggle { display: none; }
        }

        /* Tag Overlay - Bottom positioned */
        .tag-overlay {
          position: absolute;
          bottom: 0;
          left: 0;
          right: 0;
          background: linear-gradient(to top, rgba(0,0,0,0.85), rgba(0,0,0,0.5) 50%, transparent);
          padding: 2rem 1rem 1rem;
          opacity: 0;
          transform: translateY(10px);
          transition: opacity 0.3s ease, transform 0.3s ease;
          pointer-events: none;
        }

        .tag-overlay.visible {
          opacity: 1;
          transform: translateY(0);
          pointer-events: auto;
        }

        /* Desktop hover behavior */
        @media (hover: hover) {
          .image-container:hover .tag-overlay,
          .image-container:focus-within .tag-overlay {
            opacity: 1;
            transform: translateY(0);
            pointer-events: auto;
          }
        }

        .tag-preview {
          display: flex;
          flex-wrap: wrap;
          gap: 0.5rem;
          margin-bottom: 0.5rem;
          align-items: center;
        }

        .tag {
          display: inline-block;
          padding: 0.25rem 0.75rem;
          background: rgba(255, 255, 255, 0.9);
          color: #333;
          border-radius: 20px;
          font-size: 0.85rem;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          white-space: nowrap;
          backdrop-filter: blur(4px);
          box-shadow: 0 2px 4px rgba(0,0,0,0.1);
          text-decoration: none;
        }

        a.tag:hover { background: #fff; color: #000; }

        .details-link {
          display: inline-block;
          margin-top: 0.5rem;
          color: #4ecdc4;
          text-decoration: none;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          font-size: 0.9rem;
        }

        .tag[data-category="content"] { border-left: 3px solid #ff6b9d; }
        .tag[data-category="character"] { border-left: 3px solid #4ecdc4; }
        .tag[data-category="creator"] { border-left: 3px solid #95e1d3; }
        .tag[data-category="source"] { border-left: 3px solid #ffa07a; }

        .expand-btn {
          display: inline-flex;
          align-items: center;
          gap: 0.25rem;
          padding: 0.25rem 0.75rem;
          background: rgba(255, 255, 255, 0.95);
          color: #333;
          border: none;
          border-radius: 20px;
          font-size: 0.85rem;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          cursor: pointer;
          backdrop-filter: blur(4px);
          box-shadow: 0 2px 4px rgba(0,0,0,0.1);
          transition: background 0.2s ease, transform 0.1s ease;
        }

        .expand-btn:hover {
          background: rgba(255, 255, 255, 1);
          transform: scale(1.05);
        }

        .expand-btn:focus {
          outline: 2px solid #4ecdc4;
          outline-offset: 2px;
        }

        .expand-btn::after {
          content: '▼';
          font-size: 0.7rem;
          transition: transform 0.3s ease;
        }

        .expand-btn.expanded::after {
          transform: rotate(180deg);
        }

        /* Expanded Metadata View */
        .metadata-panel {
          position: fixed;
          bottom: 0;
          left: 0;
          right: 0;
          background: #fff;
          border-top: 1px solid #ddd;
          box-shadow: 0 -4px 20px rgba(0,0,0,0.15);
          max-height: 60vh;
          overflow-y: auto;
          padding: 1.5rem;
          transform: translateY(100%);
          transition: transform 0.3s ease-in-out;
          z-index: 1000;
        }

        .metadata-panel.open {
          transform: translateY(0);
        }

        .metadata-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 1rem;
        }

        .metadata-header h2 {
          margin: 0;
          font-size: 1.25rem;
          font-weight: 500;
          color: #333;
        }

        .close-btn {
          background: none;
          border: none;
          font-size: 1.5rem;
          cursor: pointer;
          color: #666;
          padding: 0.25rem;
          line-height: 1;
          transition: color 0.2s ease;
        }

        .close-btn:hover {
          color: #000;
        }

        .close-btn:focus {
          outline: 2px solid #4ecdc4;
          outline-offset: 2px;
        }

        .metadata-section {
          margin-bottom: 1.5rem;
        }

        .metadata-section h3 {
          font-size: 1rem;
          font-weight: 500;
          color: #666;
          margin: 0 0 0.75rem 0;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }

        .tag-category {
          margin-bottom: 1rem;
        }

        .tag-category-name {
          font-size: 0.9rem;
          font-weight: 600;
          color: #555;
          margin-bottom: 0.5rem;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }

        .tag-list {
          display: flex;
          flex-wrap: wrap;
          gap: 0.5rem;
        }

        .metadata-info {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
          gap: 1rem;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          font-size: 0.9rem;
        }

        .metadata-item {
          display: flex;
          flex-direction: column;
          gap: 0.25rem;
        }

        .metadata-label {
          font-weight: 600;
          color: #666;
        }

        .metadata-value {
          color: #333;
        }

        .metadata-value a {
          color: #4ecdc4;
          text-decoration: none;
        }

        .metadata-value a:hover {
          text-decoration: underline;
        }

        /* Skeleton loading animation */
        .skeleton-text {
          display: inline-block;
          background: linear-gradient(90deg, #f0f0f0 25%, #e0e0e0 50%, #f0f0f0 75%);
          background-size: 200% 100%;
          animation: skeleton-loading 1.5s ease-in-out infinite;
          border-radius: 4px;
          color: transparent;
          user-select: none;
        }

        @keyframes skeleton-loading {
          0% { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }

        /* Artist Credit Display */
        .artist-credit {
          text-align: center;
          margin: 0 auto 0.5rem;
          max-width: 600px;
          min-height: 80px;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }

        .artist-credit-label {
          font-size: 0.75rem;
          color: #888;
          text-transform: uppercase;
          letter-spacing: 0.1em;
          margin-bottom: 0.25rem;
        }

        .artist-credit-name {
          font-size: 1.1rem;
          font-weight: 600;
          color: #333;
          margin-bottom: 0.25rem;
        }

        .artist-credit-name a {
          color: #333;
          text-decoration: none;
          transition: color 0.2s ease;
        }

        .artist-credit-name a:hover {
          color: #4ecdc4;
        }

        .artist-credit-social {
          font-size: 0.9rem;
          color: #666;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 0.35rem;
        }

        .artist-credit-social a {
          color: #4ecdc4;
          text-decoration: none;
          display: inline-flex;
          align-items: center;
          gap: 0.25rem;
          transition: color 0.2s ease;
        }

        .artist-credit-social a:hover {
          color: #3ab5ac;
          text-decoration: underline;
        }

        .artist-credit-social::before {
          content: '→';
          font-size: 0.9rem;
          color: #999;
        }

        .artist-credit-help {
          font-size: 0.85rem;
          color: #888;
          font-style: italic;
        }

        .artist-credit-help a {
          color: #4ecdc4;
          text-decoration: none;
          font-style: normal;
        }

        .artist-credit-help a:hover {
          text-decoration: underline;
        }

        .artist-unknown {
          color: #888;
          font-style: italic;
        }

        .footer-link {
          font-size: 0.75rem;
          color: #999;
          text-align: center;
          margin: 0.75rem auto 0;
        }

        .footer-link a {
          color: #999;
          text-decoration: none;
          transition: color 0.2s ease;
        }

        .footer-link a:hover {
          color: #4ecdc4;
        }

        .loading {
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          color: #666;
          font-size: 0.9rem;
          display: none;
        }

        /* Accessibility - High Contrast Mode */
        @media (prefers-contrast: high) {
          .tag, .expand-btn {
            background: #fff;
            border: 2px solid #000;
          }
        }

        /* Accessibility - Reduced Motion */
        @media (prefers-reduced-motion: reduce) {
          *,
          *::before,
          *::after {
            animation-duration: 0.01ms !important;
            animation-iteration-count: 1 !important;
            transition-duration: 0.01ms !important;
            scroll-behavior: auto !important;
          }
        }

        /* Responsive adjustments */
        @media (max-width: 600px) {
          .metadata-panel {
            max-height: 85vh;
            padding: 1rem;
            border-radius: 16px 16px 0 0;
          }

          .metadata-header {
            position: sticky;
            top: 0;
            background: white;
            padding: 0.5rem 0;
            margin-bottom: 0.75rem;
            z-index: 2;
          }

          .tag-preview {
            gap: 0.4rem;
          }

          .tag {
            font-size: 0.8rem;
            padding: 0.35rem 0.75rem;
          }

          .expand-btn {
            font-size: 0.85rem;
            padding: 0.4rem 0.8rem;
            margin-top: 0.25rem;
          }
          
          /* Better touch targets */
          .close-btn {
            padding: 0.5rem;
            margin: -0.5rem;
            font-size: 1.75rem;
          }
        }

        /* Tablet-specific adjustments */
        @media (min-width: 601px) and (max-width: 1024px) {
          .metadata-panel {
            max-height: 75vh;
            padding: 1.25rem;
            border-radius: 20px 20px 0 0;
          }

          .tag-preview {
            gap: 0.45rem;
          }

          .tag {
            font-size: 0.85rem;
            padding: 0.3rem 0.8rem;
          }
        }

        /* Overlay backdrop when panel is open */
        .backdrop {
          display: none;
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background: rgba(0, 0, 0, 0.3);
          z-index: 999;
        }

        .backdrop.visible {
          display: block;
        }
      </style>
    </head>
    <body>
      <div class="main-content">
        <div class="image-container" ${
          Number(initialImageData?.width) > 0 && Number(initialImageData?.height) > 0
            ? `style="--ar: ${(Number(initialImageData.width) / Number(initialImageData.height)).toFixed(4)}; --iw: ${Number(initialImageData.width)}px;"`
            : ''
        }>
          <div class="loading" aria-live="polite">Loading...</div>
          <img id="randomImage" alt="${escapeHtml(initialImageData?.alt_text || '')}" loading="eager" fetchpriority="high" ${
            initialImageData?.width && initialImageData?.height
              ? `width="${initialImageData.width}" height="${initialImageData.height}"`
              : ''
          } />

          <div class="tag-overlay" id="tagOverlay" aria-label="Image tags">
            <div class="tag-preview" id="tagPreview" role="navigation" aria-label="Quick tags"></div>
            <button
              class="expand-btn"
              id="expandBtn"
              aria-expanded="false"
              aria-controls="metadataPanel"
            >View all</button>
          </div>
          <button class="tags-toggle" id="tagsToggle" type="button" aria-controls="tagOverlay">Tags</button>
        </div>
      </div>

      <div class="footer-content">
        <div class="artist-credit" id="artistCredit">
          <div class="artist-credit-label">Artist</div>
          <div class="artist-credit-name" id="artistName">
            <span class="skeleton-text">Loading artist...</span>
          </div>
          <div class="artist-credit-social" id="artistSocial">
            <span class="skeleton-text">Loading details...</span>
          </div>
        </div>

        <div class="footer-link">
          <a href="/artists">artists</a> ·
          <a href="/series">series</a> ·
          <a href="/characters">characters</a> ·
          <a href="/blog">blog</a> ·
          <a href="/guide">for artists</a> ·
          <a href="mailto:lambda@cutetopop.com">contact</a> ·
          <a id="removalLink" href="mailto:lambda@cutetopop.com?subject=Removal%20request" data-template="${REMOVAL_TEMPLATE.replaceAll('&', '&amp;')}">request removal</a> ·
          <a href="https://github.com/araragi-lacking-branding/poptocute-images" target="_blank" rel="noopener noreferrer">GitHub</a>
        </div>
      </div>

      <div class="backdrop" id="backdrop" aria-hidden="true"></div>

      <aside
        class="metadata-panel"
        id="metadataPanel"
        role="complementary"
        aria-label="Image metadata"
      >
        <div class="metadata-header">
          <h2>Image Details</h2>
          <button class="close-btn" id="closeBtn" aria-label="Close metadata panel">×</button>
        </div>
        <div id="metadataContent"></div>
      </aside>

      <script>
        // SSR data - image info embedded at render time for instant display (better LCP)
        const INITIAL_IMAGE_DATA = ${initialImageData ? JSON.stringify(initialImageData).replace(/</g, '\\u003c').replace(/>/g, '\\u003e') : 'null'};
        
        // HTML escape utility for security. Quotes too: values also go into attributes.
        function escapeHtml(text) {
          return String(text == null ? '' : text)
            .split('&').join('&amp;').split('<').join('&lt;').split('>').join('&gt;')
            .split('"').join('&quot;').split("'").join('&#39;');
        }

        // Only http(s) links from the database become links (no javascript: or data:)
        function safeUrl(url) {
          try {
            const parsed = new URL(String(url));
            return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
          } catch (e) {
            return null;
          }
        }

        // A creator's credit links as <a> tags. The server sends them ready-made
        // (src/lib/artist-links.js); they are still checked and escaped here.
        function creatorLinksHtml(creator) {
          return (creator.links || [])
            .filter(link => safeUrl(link.url))
            .map(link => \`<a href="\${escapeHtml(safeUrl(link.url))}" target="_blank" rel="noopener noreferrer">\${escapeHtml(link.label)}</a>\`);
        }

        // Format file size
        function formatFileSize(bytes) {
          if (!bytes) return 'Unknown';
          if (bytes < 1024) return bytes + ' B';
          if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
          return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
        }

        // Group tags by category
        function groupTagsByCategory(tags) {
          const grouped = {};
          tags.forEach(tag => {
            if (!grouped[tag.category]) {
              grouped[tag.category] = [];
            }
            grouped[tag.category].push(tag);
          });
          return grouped;
        }

        // Profile page addresses (same rule as src/gallery/data.js)
        const CATEGORY_ROUTES = ${JSON.stringify(CATEGORY_ROUTES)};
        function tagHref(category, name) {
          return '/' + (CATEGORY_ROUTES[category] || 'tag') + '/' + encodeURIComponent(name);
        }
        function artistHref(name) {
          return '/artist/' + encodeURIComponent(name);
        }

        // A tag pill linking to its page
        function createTagElement(tag) {
          const tagEl = document.createElement('a');
          tagEl.className = 'tag';
          tagEl.href = tagHref(tag.category, tag.name);
          tagEl.textContent = tag.display_name || tag.name;
          tagEl.setAttribute('data-category', tag.category);
          tagEl.setAttribute('data-tag-id', tag.name);
          return tagEl;
        }

        // Build metadata panel content
        function buildMetadataPanel(data) {
          const content = [];

          // Tags section
          if (data.tags && data.tags.length > 0) {
            const grouped = groupTagsByCategory(data.tags);
            const categoryOrder = ['content', 'character', 'creator', 'source'];

            content.push('<div class="metadata-section"><h3>Tags</h3>');
            categoryOrder.forEach(category => {
              if (grouped[category]) {
                content.push(\`<div class="tag-category">
                  <div class="tag-category-name">\${escapeHtml(category.charAt(0).toUpperCase() + category.slice(1))}</div>
                  <div class="tag-list">\`);
                grouped[category].forEach(tag => {
                  content.push(\`<a class="tag" href="\${escapeHtml(tagHref(category, tag.name))}" data-category="\${escapeHtml(category)}" data-tag-id="\${escapeHtml(tag.name)}">\${escapeHtml(tag.display_name || tag.name)}</a>\`);
                });
                content.push('</div></div>');
              }
            });
            content.push('</div>');
          }

          // Image info section
          content.push('<div class="metadata-section"><h3>Image Information</h3>');
          content.push('<div class="metadata-info">');

          if (data.width && data.height) {
            content.push(\`<div class="metadata-item">
              <span class="metadata-label">Dimensions</span>
              <span class="metadata-value">\${data.width} × \${data.height}px</span>
            </div>\`);
          }

          if (data.file_size) {
            content.push(\`<div class="metadata-item">
              <span class="metadata-label">File Size</span>
              <span class="metadata-value">\${formatFileSize(data.file_size)}</span>
            </div>\`);
          }

          if (data.mime_type) {
            content.push(\`<div class="metadata-item">
              <span class="metadata-label">Format</span>
              <span class="metadata-value">\${escapeHtml(data.mime_type.split('/')[1].toUpperCase())}</span>
            </div>\`);
          }

          if (data.credit_name) {
            content.push(\`<div class="metadata-item">
              <span class="metadata-label">Credit</span>
              <span class="metadata-value">\${
                safeUrl(data.credit_url)
                  ? \`<a href="\${escapeHtml(safeUrl(data.credit_url))}" target="_blank" rel="noopener noreferrer">\${escapeHtml(data.credit_name)}</a>\`
                  : escapeHtml(data.credit_name)
              }</span>
            </div>\`);
          }

          if (data.credit_license) {
            content.push(\`<div class="metadata-item">
              <span class="metadata-label">License</span>
              <span class="metadata-value">\${escapeHtml(data.credit_license)}</span>
            </div>\`);
          }

          content.push('</div></div>');

          // The image's own page: full credits, license, a link to share
          if (Number(data.id) > 0) {
            content.push(\`<a class="details-link" href="/image/\${Number(data.id)}">Full credits and details →</a>\`);
          }

          return content.join('');
        }

        // Main load function
        async function loadRandomImage() {
          const loadingEl = document.querySelector('.loading');
          const img = document.getElementById('randomImage');
          const imageContainer = document.querySelector('.image-container');
          const tagOverlay = document.getElementById('tagOverlay');
          const tagPreview = document.getElementById('tagPreview');
          const expandBtn = document.getElementById('expandBtn');
          const metadataContent = document.getElementById('metadataContent');

          // Touch: one tap on the image (or the Tags button) shows or hides the
          // tags. This uses 'click', which the browser fires only for a real tap:
          // not at the end of a scroll, a long-press or a pinch. A mouse already
          // shows them on hover, so mouse clicks are left alone.
          // A long-press (held over 500 ms, or one that opened the browser's
          // image menu) is not a tap either.
          const tagsToggle = document.getElementById('tagsToggle');
          let lastPointerType = '';
          let pressStart = 0;
          let longPress = false;
          imageContainer.addEventListener('pointerdown', (e) => {
            lastPointerType = e.pointerType;
            pressStart = Date.now();
            longPress = false;
          });
          imageContainer.addEventListener('contextmenu', () => {
            longPress = true;
          });

          imageContainer.addEventListener('click', (e) => {
            if (e.target.closest('a, #expandBtn')) return;
            if (lastPointerType === 'mouse' && e.target !== tagsToggle) return;
            if (longPress || (pressStart && Date.now() - pressStart > 500)) return;
            const visible = tagOverlay.classList.toggle('visible');
            tagsToggle.setAttribute('aria-expanded', String(visible));
          });

          // Tapping anywhere else hides them again
          document.addEventListener('click', (e) => {
            if (!imageContainer.contains(e.target) && tagOverlay.classList.contains('visible')) {
              tagOverlay.classList.remove('visible');
              tagsToggle.setAttribute('aria-expanded', 'false');
            }
          });

          try {
            let data;
            
            // Use SSR data if available (much faster - no API call needed!)
            if (INITIAL_IMAGE_DATA) {
              data = INITIAL_IMAGE_DATA;
              console.log('Using SSR data - instant load');
            } else {
              // Fallback: fetch from API
              console.log('SSR data not available - fetching from API');
              const response = await fetch('/api/random', {
                headers: {
                  'Accept': 'application/json'
                },
                priority: 'high'
              });
              
              if (!response.ok) throw new Error('Failed to fetch image');
              data = await response.json();
            }

            if (!data.filename) {
              throw new Error('No image available');
            }

            // Set image dimensions BEFORE loading to prevent layout shift
            if (data.width && data.height) {
              // Set explicit dimensions on img element
              // Browser will reserve correct space based on these
              img.width = data.width;
              img.height = data.height;
              
              // Give the box the image's shape before it loads (no layout shift);
              // the CSS sizes it to fit the space left above the footer
              imageContainer.style.setProperty('--ar', (data.width / data.height).toFixed(4));
              imageContainer.style.setProperty('--iw', Number(data.width) + 'px');
            }

            // Set alt text immediately
            img.alt = data.alt_text || 'Random cute image';

            // When we have SSR data, the browser already has a preload hint from HTML
            // So we can directly set src/srcset on the img element for faster display
            if (INITIAL_IMAGE_DATA && data.urls) {
              // Browser already started fetching via preload - just set the img attributes
              img.srcset = \`
                \${data.urls.mobile} 640w,
                \${data.urls.tablet} 1024w,
                \${data.urls.desktop} 1920w
              \`.trim();
              // Sizes should match CSS: 95vw mobile, 90vw tablet, 85vw desktop
              img.sizes = '(max-width: 768px) 95vw, (max-width: 1200px) 90vw, 85vw';
              img.src = data.urls.optimized;
              
              // Use decode() for smooth rendering if available
              if (img.decode) {
                img.decode()
                  .then(() => {
                    img.classList.add('loaded');
                  })
                  .catch(() => {
                    // Decode failed, just show the image anyway
                    img.classList.add('loaded');
                  });
              } else {
                // Older browsers - use onload event
                img.onload = () => img.classList.add('loaded');
              }
            } else {
              // No SSR data - need to preload manually
              // Preload image using decode() API for smooth rendering
              // This prevents flickering by ensuring the image is fully decoded before display
              const preloadImage = new Image();
              
              // Set up responsive images with srcset
              if (data.urls) {
                preloadImage.srcset = \`
                  \${data.urls.mobile} 640w,
                  \${data.urls.tablet} 1024w,
                  \${data.urls.desktop} 1920w
                \`.trim();
                // Sizes should match CSS: 95vw mobile, 90vw tablet, 85vw desktop
                preloadImage.sizes = '(max-width: 768px) 95vw, (max-width: 1200px) 90vw, 85vw';
                preloadImage.src = data.urls.optimized;
              } else {
                // Legacy fallback if urls field not present
                const imagePath = data.filename.startsWith('images/')
                  ? \`/\${data.filename}\`
                  : \`/images/\${data.filename}\`;
                preloadImage.src = imagePath;
              }

              // Use decode() API if available (modern browsers)
              // Falls back to onload for older browsers
              const imageReady = preloadImage.decode ? 
                preloadImage.decode().catch(() => {
                  // Decode failed, wait for onload instead
                  return new Promise((resolve, reject) => {
                    preloadImage.onload = resolve;
                    preloadImage.onerror = reject;
                  });
                }) :
                new Promise((resolve, reject) => {
                  preloadImage.onload = resolve;
                  preloadImage.onerror = reject;
                });

              imageReady
                .then(() => {
                  // Image is fully loaded and decoded - transfer to display element
                  if (data.urls) {
                    img.srcset = preloadImage.srcset;
                    img.sizes = preloadImage.sizes;
                  }
                  img.src = preloadImage.src;
                  
                  // Trigger smooth fade-in
                  requestAnimationFrame(() => {
                    img.classList.add('loaded');
                  });
                })
                .catch((error) => {
                  // Image failed to load
                  console.error('Image load error:', error);
                  loadingEl.textContent = 'Failed to load image';
                  loadingEl.style.display = 'block';
                });
            }

            // Pre-warm Cloudflare cache for next random image (performance optimization)
            setTimeout(() => {
              fetch('/api/random', {
                headers: { 'Accept': 'application/json' },
                priority: 'low'
              })
              .then(res => res.json())
              .then(nextData => {
                if (nextData.urls) {
                  const prefetchLink = document.createElement('link');
                  prefetchLink.rel = 'prefetch';
                  prefetchLink.as = 'image';
                  prefetchLink.href = nextData.urls.optimized;
                  document.head.appendChild(prefetchLink);
                }
              })
              .catch(() => {}); // Silent fail - this is just optimization
            }, 1000);

            // Build tag preview (show top 5 tags)
            tagPreview.innerHTML = '';
            if (data.tags && data.tags.length > 0) {
              const previewTags = data.tags.slice(0, 5);
              previewTags.forEach(tag => {
                tagPreview.appendChild(createTagElement(tag));
              });

              // Show expand button only if there are more tags or metadata
              if (data.tags.length > 5 || data.credit_name || data.width) {
                expandBtn.style.display = 'inline-flex';
              } else {
                expandBtn.style.display = 'none';
              }
            } else {
              // Show "No tags" message when no tags are available
              const noTagsMsg = document.createElement('span');
              noTagsMsg.textContent = 'No Current Tags';
              noTagsMsg.style.color = 'rgba(255, 255, 255, 0.9)';
              noTagsMsg.style.fontSize = '0.9rem';
              noTagsMsg.style.fontWeight = '600';
              noTagsMsg.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
              tagPreview.appendChild(noTagsMsg);
              expandBtn.style.display = 'none';
            }

            // "request removal" names the image on screen (text: src/lib/removal-mail.js)
            const removalLink = document.getElementById('removalLink');
            if (removalLink && Number(data.id) > 0) {
              removalLink.href = removalLink.dataset.template
                .replaceAll('__ID__', String(Number(data.id)))
                .replaceAll('__FILE__', encodeURIComponent(data.filename.split('/').pop()));
            }

            // Display artist credit - always visible for transparency
            const artistCredit = document.getElementById('artistCredit');
            const artistName = document.getElementById('artistName');
            const artistSocial = document.getElementById('artistSocial');

            // Check if we have creators data
            const creators = data.creators || [];
            const hasCreators = creators.length > 0;

            if (!hasCreators) {
              // Show unknown artist with help option
              artistName.innerHTML = \`<span class="artist-unknown">Unknown Artist</span>\`;

              // Build email body - short and simple for universal compatibility
              const emailBody = encodeURIComponent(
                \`Thank you for helping properly credit art for ID: \${data.filename}. Please let us know your request (attribution, removal, or anything else), and we'll take action ASAP. If you'd like to help us provide as much credit as possible, knowing the artist name, social, link to their art page, and anything similar, we're happy to update. We appreciate you immensely.\`
              );

              artistSocial.innerHTML = \`<span class="artist-credit-help">Know who created this? <a href="mailto:lambda@cutetopop.com?subject=Artist Attribution - \${encodeURIComponent(data.filename)}&body=\${emailBody}">Help us attribute</a></span>\`;
            } else if (creators.length === 1) {
              // Single creator - display name and profile info
              const creator = creators[0];
              const displayName = creator.artist_display_name || creator.artist_name;
              
              // Creator name links to their profile page
              artistName.innerHTML = \`<a href="\${escapeHtml(artistHref(creator.artist_name))}">\${escapeHtml(displayName)}</a>\`;

              // Profile links (website, VGen, socials), built by the server
              artistSocial.innerHTML = creatorLinksHtml(creator).join(' · ');
            } else {
              // Multiple creators - show names, with expandable profile info
              const creatorNames = creators.map(c => \`<a href="\${escapeHtml(artistHref(c.artist_name))}">\${escapeHtml(c.artist_display_name || c.artist_name)}</a>\`).join(', ');
              artistName.innerHTML = creatorNames;

              // Build expandable profile section - show ALL creators, even without links
              const profileSections = creators.map(creator => {
                const displayName = escapeHtml(creator.artist_display_name || creator.artist_name);
                const links = creatorLinksHtml(creator);

                if (links.length > 0) {
                  return \`<span class="creator-profile"><strong>\${displayName}</strong>: \${links.join(' · ')}</span>\`;
                } else {
                  return \`<span class="creator-profile"><strong>\${displayName}</strong>: <em>Profile information pending</em></span>\`;
                }
              });

              artistSocial.innerHTML = \`<details class="creator-profiles"><summary>View profiles</summary>\${profileSections.join('<br>')}</details>\`;
            }

            // Build full metadata panel
            metadataContent.innerHTML = buildMetadataPanel(data);

          } catch (err) {
            console.error('Failed to load random image', err);
            loadingEl.textContent = 'Error loading image';
            img.alt = 'Error loading image';
          }
        }

        // Toggle metadata panel
        const expandBtn = document.getElementById('expandBtn');
        const closeBtn = document.getElementById('closeBtn');
        const metadataPanel = document.getElementById('metadataPanel');
        const backdrop = document.getElementById('backdrop');

        function openPanel() {
          metadataPanel.classList.add('open');
          backdrop.classList.add('visible');
          expandBtn.classList.add('expanded');
          expandBtn.setAttribute('aria-expanded', 'true');
          backdrop.setAttribute('aria-hidden', 'false');
        }

        function closePanel() {
          metadataPanel.classList.remove('open');
          backdrop.classList.remove('visible');
          expandBtn.classList.remove('expanded');
          expandBtn.setAttribute('aria-expanded', 'false');
          backdrop.setAttribute('aria-hidden', 'true');
        }

        expandBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (metadataPanel.classList.contains('open')) {
            closePanel();
          } else {
            openPanel();
          }
        });

        closeBtn.addEventListener('click', closePanel);
        backdrop.addEventListener('click', closePanel);

        // Keyboard navigation
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && metadataPanel.classList.contains('open')) {
            closePanel();
          }
        });

        // Initialize immediately - start loading before DOM is fully ready
        loadRandomImage();
      </script>
    </body>
    </html>
  `, {
    headers: {
      'Content-Type': 'text/html;charset=UTF-8',
      // No-cache for SSR HTML - each request gets a fresh random image
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      // Security headers
      'X-Frame-Options': 'SAMEORIGIN',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'geolocation=(), microphone=(), camera=()'
    }
  });
}
