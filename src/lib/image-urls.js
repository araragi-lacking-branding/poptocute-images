// src/lib/image-urls.js
// Addresses for showing an image at a given width, through Cloudflare Image
// Resizing (/cdn-cgi/image/...), which reads the original from /images/<file>
// (and so still applies the takedown check in servePublicImage). Pages only
// ever link resized copies: grids get small thumbnails, the image page a
// screen-sized copy. This is about what the pages hand out, not protection:
// the original stays reachable at /images/<file> for anyone who edits the URL.
//
// Under `wrangler dev` there is no Image Resizing; the Worker answers
// /cdn-cgi/image/... itself with the plain file (servePublicImage), so the
// same addresses work locally.

export const WIDTHS = { thumb: 400, thumb2x: 800, page: 1280, page2x: 1600, social: 1200 };

// filename is the R2 key ("images/<hash>.<ext>"); older rows may lack the prefix
export function imagePath(filename) {
  const name = String(filename || '');
  return name.startsWith('images/') ? `/${name}` : `/images/${name}`;
}

export function resizedSrc(filename, width) {
  return `/cdn-cgi/image/width=${width},quality=82,fit=scale-down,format=auto${imagePath(filename)}`;
}

// src + srcset pair for a 1x and 2x width
export function srcPair(filename, w1, w2) {
  const src = resizedSrc(filename, w1);
  return { src, srcset: `${src} ${w1}w, ${resizedSrc(filename, w2)} ${w2}w` };
}
