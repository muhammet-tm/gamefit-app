// The public address of this deployment, for every absolute URL a screen has
// to spell out (the legal pages' deletion link, the app's own address).
//
// One value with one default: vite.config.js imports DEFAULT_SITE_URL from
// here and substitutes VITE_SITE_URL at build time, the same value it uses for
// the canonical tag, robots.txt, sitemap.xml and llms.txt. A DNS cutover to
// gamefit.online is then an environment variable and a redeploy, with no code
// edit. Until that cutover the Vercel alias is the address that works; the
// legal pages used to send people to the deletion page on gamefit.online,
// which answered with a Base44 error page (DevOps audit of 29 November 2026,
// M8).
//
// Import-free, so Node tests and vite.config.js can load it.
export const DEFAULT_SITE_URL = 'https://gamefit-app.vercel.app';

/** The site URL without a trailing slash: VITE_SITE_URL if set, else the default. */
export function resolveSiteUrl(value) {
  const raw = typeof value === 'string' && /^https?:\/\/[^\s/]+/i.test(value.trim()) ? value.trim() : DEFAULT_SITE_URL;
  return raw.replace(/\/+$/, '');
}

export const SITE_URL = resolveSiteUrl(import.meta.env?.VITE_SITE_URL);
/** "gamefit-app.vercel.app", for text that names the address. */
export const SITE_HOST = SITE_URL.replace(/^https?:\/\//i, '');
export const DELETE_ACCOUNT_URL = `${SITE_URL}/delete-account`;
