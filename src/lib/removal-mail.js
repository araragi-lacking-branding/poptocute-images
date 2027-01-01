// src/lib/removal-mail.js
// The "request removal" link: an email to the project with the image number and
// file name already filled in, so a takedown request needs nothing looked up.
// One text, used by the image page and (as a template) by the home page script.

export const CONTACT = 'lambda@cutetopop.com';

const SITE = 'https://cutetopop.com';

// "images/<hash>.png" -> "<hash>.png"
export function fileLabel(filename) {
  return String(filename || '').split('/').pop();
}

export function removalMailto({ id, filename }) {
  const body = [
    'Please remove this image from cutetopop.com.',
    '',
    `Image: ${id}`,
    `File: ${fileLabel(filename)}`,
    `Page: ${SITE}/image/${id}`,
    '',
    '(You can send this as it is. No reason or proof is needed.)',
  ].join('\r\n');
  return `mailto:${CONTACT}?subject=${encodeURIComponent(`Removal request: image ${id}`)}&body=${encodeURIComponent(body)}`;
}

// The home page shows a random image, so its script fills these in per image
export const REMOVAL_TEMPLATE = removalMailto({ id: '__ID__', filename: '__FILE__' });
