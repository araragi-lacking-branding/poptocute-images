// src/lib/artist-links.js
// One rule for turning an artist profile's fields into public credit links.
// The admin form accepts a handle ("Nadetauu", "@Nadetauu") or a full profile
// link ("https://x.com/Nadetauu") in every social field, so both forms must
// produce the same correct link. A link that points at a different site than
// its field says (a Pixiv link in the X field) is left out rather than shown
// under the wrong name, and only http(s) links are ever produced.

const HANDLE = /^[A-Za-z0-9_.-]{1,64}$/;

// Social fields in display order. `hosts` are the sites a pasted link may point
// at (subdomains included); `fromHandle` builds the link from a bare handle.
export const SOCIAL_FIELDS = [
  {
    field: 'vgen_handle', key: 'vgen', label: 'VGen', hosts: ['vgen.co'],
    fromHandle: (h) => `https://vgen.co/${h}`,
  },
  {
    field: 'twitter_handle', key: 'x', label: 'X', hosts: ['x.com', 'twitter.com'],
    fromHandle: (h) => `https://x.com/${h}`,
  },
  {
    field: 'pixiv_id', key: 'pixiv', label: 'Pixiv', hosts: ['pixiv.net', 'pixiv.me'],
    // Pixiv profiles are addressed by the numeric user id
    fromHandle: (h) => (/^\d{1,12}$/.test(h) ? `https://www.pixiv.net/en/users/${h}` : null),
  },
  {
    field: 'instagram_handle', key: 'instagram', label: 'Instagram', hosts: ['instagram.com'],
    fromHandle: (h) => `https://www.instagram.com/${h}/`,
  },
  {
    field: 'deviantart_username', key: 'deviantart', label: 'DeviantArt', hosts: ['deviantart.com'],
    fromHandle: (h) => `https://www.deviantart.com/${h}`,
  },
];

const ALL_SOCIAL_HOSTS = SOCIAL_FIELDS.flatMap((f) => f.hosts);

function onHost(hostname, hosts) {
  const h = hostname.toLowerCase();
  return hosts.some((host) => h === host || h.endsWith(`.${host}`));
}

// A full http(s) URL, or a bare "site.tld/path" for a known social site
function parseLink(value) {
  let text = value;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    const host = text.split(/[/?#]/)[0].toLowerCase();
    if (!onHost(host, ALL_SOCIAL_HOSTS)) return null;
    text = `https://${text}`;
  }
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

// What one social field turns into: { url } or { problem } or null when empty
export function socialLink(spec, raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const asLink = parseLink(value);
  if (asLink) {
    if (!onHost(asLink.hostname, spec.hosts)) {
      return { problem: `not a ${spec.label} link, so it isn't shown` };
    }
    return { url: asLink.href };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.includes('/')) {
    return { problem: `not a ${spec.label} link or handle, so it isn't shown` };
  }
  const handle = value.replace(/^@/, '');
  const url = HANDLE.test(handle) ? spec.fromHandle(handle) : null;
  if (!url) return { problem: `not a ${spec.label} handle, so it isn't shown` };
  return { url };
}

function websiteLink(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return { url: url.href };
  } catch { /* fall through */ }
  return { problem: 'not a full http(s) link, so it isn\'t shown' };
}

function parseOtherLinks(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Compare links without the trailing slash or letter case of the host
function sameLink(a, b) {
  const norm = (u) => {
    const url = new URL(u);
    return `${url.hostname.toLowerCase().replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}${url.search}`.toLowerCase();
  };
  return norm(a) === norm(b);
}

/**
 * The public links of an artist row, plus what was left out and why.
 * Accepts the artists columns (website_url, vgen_handle, twitter_handle, ...,
 * other_links as JSON text or an array).
 * @returns {{ links: {key: string, label: string, url: string}[],
 *             problems: {field: string, message: string}[] }}
 */
export function describeArtistLinks(artist = {}) {
  const links = [];
  const problems = [];
  const add = (key, label, url) => {
    if (!links.some((l) => sameLink(l.url, url))) links.push({ key, label, url });
  };

  const website = websiteLink(artist.website_url);
  const socials = SOCIAL_FIELDS.map((spec) => ({ spec, result: socialLink(spec, artist[spec.field]) }));

  if (website?.problem) problems.push({ field: 'website_url', message: website.problem });
  // A website field holding a social profile (e.g. the VGen page) is shown once,
  // under the site's own name, when that site's field doesn't already have it
  let websiteSpec = null;
  if (website?.url) {
    websiteSpec = SOCIAL_FIELDS.find((spec) => onHost(new URL(website.url).hostname, spec.hosts)) || null;
  }

  if (website?.url && !websiteSpec) add('website', 'Website', website.url);
  for (const { spec, result } of socials) {
    if (result?.problem) problems.push({ field: spec.field, message: result.problem });
    if (result?.url) add(spec.key, spec.label, result.url);
    if (websiteSpec === spec && website?.url) add(spec.key, spec.label, website.url);
  }

  for (const item of parseOtherLinks(artist.other_links)) {
    const rawUrl = typeof item === 'string' ? item : item?.url;
    const link = websiteLink(rawUrl);
    if (!link?.url) continue;
    const given = typeof item === 'object' && item ? (item.label || item.platform || item.name) : '';
    const label = String(given || new URL(link.url).hostname.replace(/^www\./, '')).trim().slice(0, 40);
    add('other', label, link.url);
  }

  return { links, problems };
}

export function artistLinks(artist) {
  return describeArtistLinks(artist).links;
}
