// src/lib/image-urls.js
// Addresses for showing an image at a given width. In production they go through
// Cloudflare Image Resizing (/cdn-cgi/image/...), which reads the original from
// /images/<file> (and so still applies the takedown check in servePublicImage).
// Pages only ever ask for resized copies: grids get small thumbnails, the image
// page a screen-sized copy, never the uploaded original.
//
// `wrangler dev` has no Image Resizing, so on localhost the plain file is used.

export const WIDTHS = { thumb: 400, thumb2x: 800, page: 1280, page2x: 1600, social: 1200 };

export function isLocalHost(url) {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1';
}

// filename is the R2 key ("images/<hash>.<ext>"); older rows may lack the prefix
export function imagePath(filename) {
  const name = String(filename || '');
  return name.startsWith('images/') ? `/${name}` : `/images/${name}`;
}

export function resizedSrc(filename, width, { local = false } = {}) {
  const path = imagePath(filename);
  if (local) return path;
  return `/cdn-cgi/image/width=${width},quality=82,fit=scale-down,format=auto${path}`;
}

// src + srcset pair for a 1x and 2x width
export function srcPair(filename, w1, w2, opts) {
  const src = resizedSrc(filename, w1, opts);
  return opts?.local ? { src, srcset: '' } : { src, srcset: `${src} ${w1}w, ${resizedSrc(filename, w2, opts)} ${w2}w` };
}
