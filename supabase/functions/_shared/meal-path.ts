// Which meal photo a user may ask the coach to analyse.
//
// coach-g downloads the photo with the service role, so row-level security
// does not apply and this check is the whole access control. It used to be
// `path.startsWith(userId + '/')`, which "<my id>/../<other id>/photo.jpg"
// also satisfies: the path starts in the caller's folder and then walks out
// of it.
//
// The rule now is a whitelist. A path is accepted only when it is exactly
//
//     <the caller's user id> "/" <file name>
//
// and the file name is made of letters, digits, dot, underscore and hyphen,
// starts with a letter or digit, and contains no "..". No slash can appear
// after the folder, so there is no second path segment to climb through, and
// no percent sign, backslash or control character to smuggle one in. The
// client (NutritionTab.jsx) names uploads "<timestamp>-<sanitised name>",
// which always fits.
//
// Pure: no Deno, no network. tests/unit/coach-hardening.test.ts runs it.

const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const USER_ID = /^[A-Za-z0-9-]{1,64}$/;

/** The path if the caller may read it, otherwise null. */
export function ownMealPhotoPath(imagePath: unknown, userId: string): string | null {
  if (typeof imagePath !== 'string' || !USER_ID.test(userId)) return null;
  const prefix = `${userId}/`;
  if (!imagePath.startsWith(prefix)) return null;
  const name = imagePath.slice(prefix.length);
  if (!FILE_NAME.test(name) || name.includes('..')) return null;
  return imagePath;
}
