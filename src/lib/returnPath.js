/**
 * Where to go after signing in. RequireSession passes the page a signed-out
 * visitor tried to open as router state, which a link cannot set, but the
 * value is still checked: only a path inside this app, never another origin
 * ("//host" or "/\host" are read by browsers as one), and never back to a
 * sign-in screen.
 */
const AUTH_PAGES = ['/login', '/register', '/forgot-password', '/reset-password'];

export function safeReturnPath(from, fallback = '/dashboard') {
  if (typeof from !== 'string' || from.length > 512) return fallback;
  if (!from.startsWith('/') || from.startsWith('//') || from.startsWith('/\\')) return fallback;
  if (/[\u0000-\u001f\\]/.test(from)) return fallback;
  const path = from.split(/[?#]/)[0];
  if (path === '/' || AUTH_PAGES.some((p) => path === p || path.startsWith(`${p}/`))) return fallback;
  return from;
}
