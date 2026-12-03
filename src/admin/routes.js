// src/admin/routes.js
// Admin API routes and authentication

import { generateAdminUI } from './ui.js';
import { generateBlogAdminUI, handleBlogAdminAPI, handleBlogPreview } from './blog.js';
import { isImageKey } from '../lib/visibility.js';
import { handleSync, syncKVCache } from './sync.js';
import { handleUpload } from './upload.js';
import { handleMetadataBackfill, handleMetadataValidation } from './metadata-sync.js';
import {
  getAllArtists,
  getArtistById,
  createArtist,
  updateArtist,
  deleteArtist,
  linkArtistTag,
  unlinkArtistTag,
  getArtistImages
} from './artists.js';

// Handle admin routes
export async function handleAdminRequest(request, env, url) {
  const path = url.pathname;

  // Serve admin UI - redirect /admin to /admin/images
  if (path === '/admin' || path === '/admin/') {
    return Response.redirect(url.origin + '/admin/images', 302);
  }

  // Serve admin images UI
  if (path === '/admin/images') {
    return new Response(generateAdminUI('images'), {
      headers: {
        'Content-Type': 'text/html;charset=UTF-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      }
    });
  }

  // Serve admin artists UI
  if (path === '/admin/artists') {
    return new Response(generateAdminUI('artists'), {
      headers: {
        'Content-Type': 'text/html;charset=UTF-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      }
    });
  }

  // Serve admin blog editor
  if (path === '/admin/blog') {
    return new Response(generateBlogAdminUI(), {
      headers: {
        'Content-Type': 'text/html;charset=UTF-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      }
    });
  }

  // Preview any post (drafts included) as it will look on the public blog
  const previewMatch = path.match(/^\/admin\/blog\/preview\/(\d+)$/);
  if (previewMatch) {
    return handleBlogPreview(env, url, parseInt(previewMatch[1], 10));
  }

  // Admin API routes
  if (path.startsWith('/api/admin/')) {
    return handleAdminAPI(request, env, url);
  }

  return new Response('Not Found', { status: 404 });
}

async function serveAdminImageFile(env, key) {
  const object = isImageKey(key) ? await env.IMAGES.get(key) : null;
  if (!object) return new Response('Image not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  const type = object.httpMetadata?.contentType || '';
  return new Response(object.body, {
    headers: {
      'Content-Type': /^image\/(jpeg|png|gif|webp|avif)$/.test(type) ? type : 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store'
    }
  });
}

// Handle admin API endpoints
async function handleAdminAPI(request, env, url) {
  const path = url.pathname.replace('/api/admin', '');
  const method = request.method;

  // CORS configuration with allowed origins
  const origin = request.headers.get('Origin');
  const allowedOrigins = [
    'https://cutetopop.com',
    'https://www.cutetopop.com',
    'http://localhost:8787',      // Wrangler dev
    'http://127.0.0.1:8787',
    'http://localhost:3000',       // Alternative dev server
    'http://127.0.0.1:3000'
  ];

  // Check if origin matches allowed list or is a subdomain of cutetopop.com
  const isAllowed = origin && (
    allowedOrigins.includes(origin) ||
    origin.match(/^https:\/\/([a-z0-9-]+\.)?cutetopop\.com$/)
  );

  const corsHeaders = {
    'Access-Control-Allow-Origin': isAllowed ? origin : 'https://cutetopop.com',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json'
  };

  if (method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // /api/admin/posts[/:id] - blog posts (src/admin/blog.js)
    const blogResponse = await handleBlogAdminAPI(request, env, path, corsHeaders);
    if (blogResponse) return blogResponse;

    // GET /api/admin/files/images/<file> - any image file, hidden ones included,
    // for the admin pages (public /images/ only serves public images)
    if (path.startsWith('/files/') && (method === 'GET' || method === 'HEAD')) {
      return await serveAdminImageFile(env, path.slice('/files/'.length));
    }

    // GET /api/admin/tags - Get all tags organized by category
    if (path === '/tags' && method === 'GET') {
      return await getAllTags(env, corsHeaders);
    }

    // POST /api/admin/tags - Create new tag
    if (path === '/tags' && method === 'POST') {
      return await createTag(request, env, corsHeaders);
    }

    // GET /api/admin/images/:id - Get image with full metadata
    if (path.match(/^\/images\/\d+$/) && method === 'GET') {
      const imageId = path.split('/').pop();
      return await getImageDetails(env, imageId, corsHeaders);
    }

    // GET /api/admin/images - Get all images (including hidden) for admin
    if (path === '/images' && method === 'GET') {
      return await getAllImagesAdmin(env, url, corsHeaders);
    }

    // PUT /api/admin/images/:id - Update image metadata
    if (path.match(/^\/images\/\d+$/) && method === 'PUT') {
      const imageId = path.split('/').pop();
      return await updateImageMetadata(request, env, imageId, corsHeaders);
    }

    // PATCH /api/admin/images/:id/status - Update image status
    if (path.match(/^\/images\/\d+\/status$/) && method === 'PATCH') {
      const imageId = parseInt(path.split('/')[2]);
      return await handleUpdateImageStatus(request, env, imageId, corsHeaders);
    }

    // PATCH /api/admin/tags/:id/status - Update tag status
    if (path.match(/^\/tags\/\d+\/status$/) && method === 'PATCH') {
      const tagId = parseInt(path.split('/')[2]);
      return await handleUpdateTagStatus(request, env, tagId, corsHeaders);
    }

    // POST /api/admin/upload - Upload new image
    if (path === '/upload' && method === 'POST') {
      return await handleUpload(request, env);
    }
    // POST /api/admin/sync - Sync D1 to KV
    if (path === '/sync' && method === 'POST') {
      return handleSync(env);
    }

    // POST /api/admin/sync-kv - Sync D1 to KV cache
    if (path === '/sync-kv' && method === 'POST') {
      return await syncKVCache(env, corsHeaders);
    }

    // ============================================
    // METADATA SYNC ROUTES
    // ============================================

    // POST /api/admin/metadata/backfill - Backfill metadata for images
    // Query params: ?dry-run=true&limit=10&force-all=false
    if (path === '/metadata/backfill' && method === 'POST') {
      return await handleMetadataBackfill(request, env, url);
    }

    // GET /api/admin/metadata/validate - Check metadata completeness
    if (path === '/metadata/validate' && method === 'GET') {
      return await handleMetadataValidation(env);
    }

    // ============================================
    // ARTIST ROUTES
    // ============================================

    // GET /api/admin/artists - Get all artists
    if (path === '/artists' && method === 'GET') {
      return await handleGetArtists(env, url, corsHeaders);
    }

    // POST /api/admin/artists - Create new artist
    if (path === '/artists' && method === 'POST') {
      return await handleCreateArtist(request, env, corsHeaders);
    }

    // GET /api/admin/artists/:id - Get artist by ID
    if (path.match(/^\/artists\/\d+$/) && method === 'GET') {
      const artistId = parseInt(path.split('/').pop());
      return await handleGetArtist(env, artistId, corsHeaders);
    }

    // PUT /api/admin/artists/:id - Update artist
    if (path.match(/^\/artists\/\d+$/) && method === 'PUT') {
      const artistId = parseInt(path.split('/').pop());
      return await handleUpdateArtist(request, env, artistId, corsHeaders);
    }

    // DELETE /api/admin/artists/:id - Delete artist
    if (path.match(/^\/artists\/\d+$/) && method === 'DELETE') {
      const artistId = parseInt(path.split('/').pop());
      return await handleDeleteArtist(env, artistId, corsHeaders);
    }

    // PATCH /api/admin/artists/:id/status - Update artist status
    if (path.match(/^\/artists\/\d+\/status$/) && method === 'PATCH') {
      const artistId = parseInt(path.split('/')[2]);
      return await handleUpdateArtistStatus(request, env, artistId, corsHeaders);
    }

    // GET /api/admin/artists/:id/images - Get artist's images
    if (path.match(/^\/artists\/\d+\/images$/) && method === 'GET') {
      const artistId = parseInt(path.split('/')[2]);
      return await handleGetArtistImages(env, artistId, url, corsHeaders);
    }

    // POST /api/admin/artists/:id/tags - Link tag to artist
    if (path.match(/^\/artists\/\d+\/tags$/) && method === 'POST') {
      const artistId = parseInt(path.split('/')[2]);
      return await handleLinkArtistTag(request, env, artistId, corsHeaders);
    }

    // DELETE /api/admin/artists/:artistId/tags/:tagId - Unlink tag from artist
    if (path.match(/^\/artists\/\d+\/tags\/\d+$/) && method === 'DELETE') {
      const parts = path.split('/');
      const artistId = parseInt(parts[2]);
      const tagId = parseInt(parts[4]);
      return await handleUnlinkArtistTag(env, artistId, tagId, corsHeaders);
    }

    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: corsHeaders
    });

  } catch (error) {
    console.error('Admin API Error:', error);
    return new Response(JSON.stringify({ error: 'Internal server error' }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// Get all tags organized by category
async function getAllTags(env, corsHeaders) {
  const results = await env.DB.prepare(`
    SELECT
      t.id,
      t.name,
      t.display_name,
      tc.name as category,
      COUNT(it.image_id) as usage_count
    FROM tags t
    JOIN tag_categories tc ON t.category_id = tc.id
    LEFT JOIN image_tags it ON t.id = it.tag_id
    GROUP BY t.id
    ORDER BY tc.sort_order, t.name
  `).all();

  // Organize by category
  const organized = {
    content: [],
    character: [],
    creator: [],
    source: []
  };

  results.results.forEach(tag => {
    if (organized[tag.category]) {
      organized[tag.category].push(tag);
    }
  });

  return new Response(JSON.stringify(organized), { headers: corsHeaders });
}

// Get all images for admin (including hidden ones)
async function getAllImagesAdmin(env, url, corsHeaders) {
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '1000'), 1000);
  const offset = parseInt(url.searchParams.get('offset') || '0');

  try {
    const results = await env.DB.prepare(`
      SELECT
        i.id,
        i.filename,
        i.original_filename,
        i.title,
        i.alt_text,
        i.status,
        i.created_at,
        i.file_hash,
        c.name AS credit_name,
        c.artist_id,
        a.name AS artist_name,
        a.display_name AS artist_display_name,
        a.verified AS artist_verified,
        (
          SELECT group_concat(COALESCE(t.display_name, t.name), char(31))
          FROM image_tags it
          JOIN tags t ON t.id = it.tag_id
          WHERE it.image_id = i.id
        ) AS tag_names
      FROM images i
      LEFT JOIN credits c ON i.credit_id = c.id
      LEFT JOIN artists a ON c.artist_id = a.id
      ORDER BY i.created_at DESC, i.id DESC
      LIMIT ? OFFSET ?
    `).bind(limit, offset).all();

    // Every tag (creator tags included) as a list, so the image finder in the
    // admin page can search by tag or artist name
    const images = results.results.map(({ tag_names, ...image }) => ({
      ...image,
      tags: tag_names ? tag_names.split('\u001f') : []
    }));

    return new Response(JSON.stringify({
      images,
      count: results.results.length,
      limit,
      offset
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (error) {
    console.error('Error fetching admin images:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// Create new tag
async function createTag(request, env, corsHeaders) {
  try {
    const { name, category, display_name } = await request.json();

    if (!name || !category) {
      return new Response(JSON.stringify({ error: 'Name and category required' }), {
        status: 400,
        headers: corsHeaders
      });
    }

    // Get category ID
    const categoryResult = await env.DB.prepare(
      `SELECT id FROM tag_categories WHERE name = ?`
    ).bind(category).first();

    if (!categoryResult) {
      return new Response(JSON.stringify({ error: 'Invalid category' }), {
        status: 400,
        headers: corsHeaders
      });
    }

    // Normalize tag name - remove leading/trailing spaces, collapse whitespace, convert special chars
    const tagSlug = name
      .trim()
      .replace(/\s+/g, '-')           // Collapse spaces to hyphens
      .replace(/[\u2013\u2014]/g, '-') // Replace en-dash and em-dash with hyphen
      .replace(/[\u2018\u2019]/g, "'") // Replace smart quotes
      .replace(/[\u201C\u201D]/g, '"')
      .toLowerCase();

    // Create tag
    const result = await env.DB.prepare(`
      INSERT INTO tags (name, display_name, category_id)
      VALUES (?, ?, ?)
    `).bind(
      tagSlug,
      display_name || name.trim(),  // Use trimmed original for display
      categoryResult.id
    ).run();

    const tagId = result.meta.last_row_id;

    // If this is a creator tag, auto-create/link an artist profile
    if (category === 'creator') {
      try {
        // Check if artist already exists with this name
        const existingArtist = await env.DB.prepare(
          `SELECT id FROM artists WHERE name = ?`
        ).bind(tagSlug).first();

        let artistId;
        if (existingArtist) {
          artistId = existingArtist.id;
        } else {
          // Create new artist profile
          const artistResult = await env.DB.prepare(`
            INSERT INTO artists (name, display_name, verified, featured, updated_at)
            VALUES (?, ?, 0, 0, datetime('now'))
          `).bind(tagSlug, display_name || name.trim()).run();
          
          artistId = artistResult.meta.last_row_id;
        }

        // Link artist to creator tag
        await env.DB.prepare(`
          INSERT OR IGNORE INTO artist_tags (artist_id, tag_id)
          VALUES (?, ?)
        `).bind(artistId, tagId).run();
      } catch (error) {
        console.error('Failed to create/link artist profile:', error);
        // Don't fail the tag creation if artist creation fails
      }
    }

    return new Response(JSON.stringify({
      success: true,
      tag: {
        id: tagId,
        name: tagSlug,
        display_name: display_name || name,
        category: category
      }
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error creating tag:', error);
    return new Response(JSON.stringify({ 
      error: 'Internal server error',
      details: error.message 
    }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// Get detailed image information
async function getImageDetails(env, imageId, corsHeaders) {
  // Get image data with new metadata fields
  const image = await env.DB.prepare(`
    SELECT
      i.*
    FROM images i
    WHERE i.id = ?
  `).bind(imageId).first();

  if (!image) {
    return new Response(JSON.stringify({ error: 'Image not found' }), {
      status: 404,
      headers: corsHeaders
    });
  }

  // Get tags for this image
  const tags = await env.DB.prepare(`
    SELECT
      t.id,
      t.name,
      t.display_name,
      tc.name as category
    FROM image_tags it
    JOIN tags t ON it.tag_id = t.id
    JOIN tag_categories tc ON t.category_id = tc.id
    WHERE it.image_id = ?
    ORDER BY tc.sort_order, t.name
  `).bind(imageId).all();

  return new Response(JSON.stringify({
    ...image,
    tags: tags.results
  }), {
    headers: corsHeaders
  });
}

// Update image metadata (tags and image info)
async function updateImageMetadata(request, env, imageId, corsHeaders) {
  const { tags, metadata } = await request.json();

  // Tag ids must be positive integers: they go into SQL (as bound values below)
  if (tags !== undefined && (!Array.isArray(tags) || tags.length > 200 || !tags.every((t) => Number.isInteger(t) && t > 0))) {
    return new Response(JSON.stringify({ error: 'tags must be an array of tag ids' }), { status: 400, headers: corsHeaders });
  }

  try {
    // Handle image metadata fields
    if (metadata) {
      await env.DB.prepare(`
        UPDATE images
        SET title = ?,
            source = ?,
            license = ?,
            permissions = ?,
            notes = ?,
            updated_at = datetime('now')
        WHERE id = ?
      `).bind(
        metadata.title || null,
        metadata.source || null,
        metadata.license || null,
        metadata.permissions || null,
        metadata.notes || null,
        imageId
      ).run();
    }

    // Handle tags
    if (Array.isArray(tags)) {
      // Get current tags to compare
      const currentTags = await env.DB.prepare(`
        SELECT tag_id FROM image_tags WHERE image_id = ?
      `).bind(imageId).all();
      
      const currentTagIds = new Set(currentTags.results.map(t => t.tag_id));
      const newTagIds = new Set(tags);
      
      // Remove tags that are no longer selected
      // Add and remove in one batch (one transaction), every value bound, one
      // statement per tag so no statement nears D1's 100-parameter limit
      const tagsToRemove = [...currentTagIds].filter(id => !newTagIds.has(id));
      const tagsToAdd = [...newTagIds].filter(id => !currentTagIds.has(id));
      const statements = [
        ...tagsToRemove.map(tagId => env.DB.prepare(
          'DELETE FROM image_tags WHERE image_id = ? AND tag_id = ?'
        ).bind(imageId, tagId)),
        ...tagsToAdd.map(tagId => env.DB.prepare(
          'INSERT OR IGNORE INTO image_tags (image_id, tag_id) SELECT ?, id FROM tags WHERE id = ?'
        ).bind(imageId, tagId)),
      ];
      if (statements.length > 0) {
        await env.DB.batch(statements);
      }
      
      // After updating tags, sync credits for this image if it has creator tags
      // Step 1: Ensure credits exist for all artists with creator tags
      await env.DB.prepare(`
        INSERT OR IGNORE INTO credits (name, artist_id, verified, notes)
        SELECT 
          COALESCE(a.display_name, a.name) as name,
          a.id as artist_id,
          a.verified,
          'Auto-created from artist profile for creator tag linking'
        FROM artists a
        JOIN artist_tags at ON a.id = at.artist_id
        JOIN tags t ON at.tag_id = t.id
        JOIN tag_categories tc ON t.category_id = tc.id
        WHERE tc.name = 'creator'
          AND a.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM credits c WHERE c.artist_id = a.id)
      `).run();
      
      // Step 2: Link this image to the appropriate credit based on creator tags
      await env.DB.prepare(`
        UPDATE images
        SET credit_id = (
          SELECT c.id
          FROM image_tags it
          JOIN tags t ON it.tag_id = t.id
          JOIN tag_categories tc ON t.category_id = tc.id
          JOIN artist_tags at ON t.id = at.tag_id
          JOIN credits c ON at.artist_id = c.artist_id
          WHERE it.image_id = ?
            AND tc.name = 'creator'
            AND c.artist_id IS NOT NULL
          LIMIT 1
        )
        WHERE id = ?
          AND EXISTS (
            SELECT 1
            FROM image_tags it
            JOIN tags t ON it.tag_id = t.id
            JOIN tag_categories tc ON t.category_id = tc.id
            WHERE it.image_id = ?
              AND tc.name = 'creator'
          )
      `).bind(imageId, imageId, imageId).run();
    }

    return new Response(JSON.stringify({ success: true }), {
      headers: corsHeaders
    });

  } catch (error) {
    console.error('Error updating metadata:', error);
    return new Response(JSON.stringify({
      error: 'Failed to update metadata',
      details: error.message
    }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// ============================================
// ARTIST API HANDLERS
// ============================================

// GET /api/admin/artists
async function handleGetArtists(env, url, corsHeaders) {
  try {
    const searchParams = url.searchParams;
    const options = {
      featured: searchParams.get('featured') === 'true' ? true : searchParams.get('featured') === 'false' ? false : undefined,
      search: searchParams.get('search') || undefined,
      limit: parseInt(searchParams.get('limit')) || 50,
      offset: parseInt(searchParams.get('offset')) || 0
    };

    const artists = await getAllArtists(env, options);

    return new Response(JSON.stringify({
      success: true,
      artists,
      count: artists.length
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error getting artists:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// GET /api/admin/artists/:id
async function handleGetArtist(env, artistId, corsHeaders) {
  try {
    const artist = await getArtistById(env, artistId);

    if (!artist) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Artist not found'
      }), {
        status: 404,
        headers: corsHeaders
      });
    }

    return new Response(JSON.stringify({
      success: true,
      artist
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error getting artist:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// POST /api/admin/artists
async function handleCreateArtist(request, env, corsHeaders) {
  try {
    const artistData = await request.json();
    const artist = await createArtist(env, artistData);

    // Trigger sync to update KV cache
    await syncKVCache(env, corsHeaders);

    return new Response(JSON.stringify({
      success: true,
      artist,
      message: 'Artist created successfully'
    }), {
      status: 201,
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error creating artist:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 400,
      headers: corsHeaders
    });
  }
}

// PUT /api/admin/artists/:id
async function handleUpdateArtist(request, env, artistId, corsHeaders) {
  try {
    const updates = await request.json();
    const artist = await updateArtist(env, artistId, updates);

    // Trigger sync to update KV cache
    await syncKVCache(env, corsHeaders);

    return new Response(JSON.stringify({
      success: true,
      artist,
      message: 'Artist updated successfully'
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error updating artist:', error);
    const status = error.message === 'Artist not found' ? 404 : 400;
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status,
      headers: corsHeaders
    });
  }
}

// DELETE /api/admin/artists/:id
async function handleDeleteArtist(env, artistId, corsHeaders) {
  try {
    await deleteArtist(env, artistId);

    return new Response(JSON.stringify({
      success: true,
      message: 'Artist deleted successfully'
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error deleting artist:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 400,
      headers: corsHeaders
    });
  }
}

// GET /api/admin/artists/:id/images
async function handleGetArtistImages(env, artistId, url, corsHeaders) {
  try {
    const searchParams = url.searchParams;
    const options = {
      limit: parseInt(searchParams.get('limit')) || 50,
      offset: parseInt(searchParams.get('offset')) || 0,
      status: searchParams.get('status') || 'active'
    };

    const images = await getArtistImages(env, artistId, options);

    return new Response(JSON.stringify({
      success: true,
      images,
      count: images.length
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error getting artist images:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// POST /api/admin/artists/:id/tags
async function handleLinkArtistTag(request, env, artistId, corsHeaders) {
  try {
    const { tag_id } = await request.json();

    if (!tag_id) {
      throw new Error('tag_id is required');
    }

    await linkArtistTag(env, artistId, tag_id);

    return new Response(JSON.stringify({
      success: true,
      message: 'Tag linked to artist successfully'
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error linking artist tag:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 400,
      headers: corsHeaders
    });
  }
}

// DELETE /api/admin/artists/:artistId/tags/:tagId
async function handleUnlinkArtistTag(env, artistId, tagId, corsHeaders) {
  try {
    await unlinkArtistTag(env, artistId, tagId);

    return new Response(JSON.stringify({
      success: true,
      message: 'Tag unlinked from artist successfully'
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error unlinking artist tag:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 400,
      headers: corsHeaders
    });
  }
}

// ============================================
// STATUS MANAGEMENT HANDLERS
// ============================================

// PATCH /api/admin/images/:id/status
async function handleUpdateImageStatus(request, env, imageId, corsHeaders) {
  try {
    const { status } = await request.json();
    
    // Validate status
    const validStatuses = ['active', 'hidden', 'deleted'];
    if (!validStatuses.includes(status)) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Invalid status. Must be: active, hidden, or deleted'
      }), {
        status: 400,
        headers: corsHeaders
      });
    }

    // Update image status
    await env.DB.prepare(`
      UPDATE images 
      SET status = ?, updated_at = datetime('now')
      WHERE id = ?
    `).bind(status, imageId).run();

    // Trigger sync to update KV cache
    await syncKVCache(env);

    return new Response(JSON.stringify({
      success: true,
      message: `Image status updated to ${status}`,
      status
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error updating image status:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// PATCH /api/admin/tags/:id/status
async function handleUpdateTagStatus(request, env, tagId, corsHeaders) {
  try {
    const { status } = await request.json();
    
    // Validate status
    const validStatuses = ['active', 'hidden', 'deleted'];
    if (!validStatuses.includes(status)) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Invalid status. Must be: active, hidden, or deleted'
      }), {
        status: 400,
        headers: corsHeaders
      });
    }

    // Get affected image count before update
    const affectedCount = await env.DB.prepare(`
      SELECT COUNT(DISTINCT image_id) as count
      FROM image_tags
      WHERE tag_id = ?
    `).bind(tagId).first();

    // Update tag status
    await env.DB.prepare(`
      UPDATE tags 
      SET status = ?
      WHERE id = ?
    `).bind(status, tagId).run();

    // Trigger sync to update KV cache
    await syncKVCache(env);

    return new Response(JSON.stringify({
      success: true,
      message: `Tag status updated to ${status}`,
      status,
      affected_images: affectedCount.count
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error updating tag status:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

// PATCH /api/admin/artists/:id/status
async function handleUpdateArtistStatus(request, env, artistId, corsHeaders) {
  try {
    const { status } = await request.json();
    
    // Validate status
    const validStatuses = ['active', 'hidden', 'deleted'];
    if (!validStatuses.includes(status)) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Invalid status. Must be: active, hidden, or deleted'
      }), {
        status: 400,
        headers: corsHeaders
      });
    }

    // Get affected image count before update
    const affectedCount = await env.DB.prepare(`
      SELECT COUNT(DISTINCT i.id) as count
      FROM images i
      JOIN credits c ON i.credit_id = c.id
      WHERE c.artist_id = ?
    `).bind(artistId).first();

    // Update artist status
    await env.DB.prepare(`
      UPDATE artists 
      SET status = ?, updated_at = datetime('now')
      WHERE id = ?
    `).bind(status, artistId).run();

    // Trigger sync to update KV cache
    await syncKVCache(env);

    return new Response(JSON.stringify({
      success: true,
      message: `Artist status updated to ${status}`,
      status,
      affected_images: affectedCount.count
    }), {
      headers: corsHeaders
    });
  } catch (error) {
    console.error('Error updating artist status:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error.message
    }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

