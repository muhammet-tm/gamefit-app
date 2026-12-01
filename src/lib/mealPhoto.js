// A meal photo is re-encoded in the browser before it is uploaded.
//
// Why: a phone photo can carry EXIF and similar metadata, such as GPS
// coordinates, the device make and model, and the time it was taken. The
// upload used to send the original file, so those bytes were stored in the
// meal-photos bucket and forwarded to the AI provider with the picture (code
// audit of 29 November 2026, M3). Drawing the decoded pixels onto a canvas and
// encoding a new JPEG keeps the picture and nothing else: a canvas has no
// metadata to write.
//
// It also shrinks the photo. The bucket and the server refuse anything over
// 5 MB, and a modern phone photo is often larger; 1,600 pixels on the long
// side is plenty to tell rice from pasta and keeps a photo near 300 to 600 KB.
//
// If the browser cannot decode the file (HEIC on a browser without HEIC
// support, a corrupt file), the photo is NOT uploaded as it is: the caller
// shows the error, because sending the original is exactly what this exists
// to prevent.
//
// The size and naming helpers are pure, so tests/unit/client-audit.test.ts
// runs them under Node; tests/audit-round.spec.js runs prepareMealPhoto in a
// real browser (EXIF removal, the size limit, an undecodable file).
//
// An upload whose analysis then fails is removed again (discardMealPhoto),
// best effort, so a failed attempt does not leave a photo in the bucket (final
// audit of 1 December 2026, n10). A photo that was analyzed is kept: Today's
// Log shows it through a signed URL that is stored with the meal and expires
// after 7 days (not changed here).

export const MAX_PHOTO_DIMENSION = 1600;
export const PHOTO_QUALITY = 0.85;
/** The bucket's limit (migration 20260815120001) and the server's. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const PHOTO_TYPE = 'image/jpeg';

export const UNREADABLE_PHOTO =
  'This photo could not be read. Try a JPEG or PNG photo, or take a new one with the camera.';
export const PHOTO_TOO_LARGE = 'This photo is too large to analyze, even after shrinking it. Try another photo.';

/**
 * Removes an uploaded meal photo whose analysis failed. Best effort: an error,
 * thrown or returned, is ignored, because the user already sees why the
 * analysis failed and a leftover photo is only housekeeping (the storage
 * policy lets a user delete only their own folder, and account deletion
 * empties it). `storage` is the Supabase client's `storage`.
 */
export async function discardMealPhoto(storage, path) {
  if (!storage || !path) return;
  try {
    await storage.from('meal-photos').remove([path]);
  } catch {
    // Ignored on purpose.
  }
}

/** The size to draw at: the long side at most `max`, the aspect ratio kept, never enlarged. */
export function fitWithin(width, height, max = MAX_PHOTO_DIMENSION) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * The storage name for an upload: "<epoch ms>.jpg". The server accepts
 * exactly "<user id>/<letters, digits, dot, underscore, hyphen>"
 * (supabase/functions/_shared/meal-path.ts). The original file name is not
 * used: it can carry a date, a place or a person's name.
 */
export function mealPhotoName(now = Date.now()) {
  return `${Math.max(0, Math.floor(Number(now) || 0))}.jpg`;
}

/** Decode with the EXIF orientation applied, so a portrait photo stays upright once the metadata is gone. */
async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // Fall through to the <img> path, which some browsers decode more formats with.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toBlob(canvas, quality) {
  if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({ type: PHOTO_TYPE, quality });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(UNREADABLE_PHOTO))), PHOTO_TYPE, quality);
  });
}

/**
 * Re-encode a chosen photo as a metadata-free JPEG.
 * @param {Blob} file
 * @returns {Promise<Blob>} a JPEG with no EXIF, at most MAX_PHOTO_DIMENSION on its long side
 */
export async function prepareMealPhoto(file) {
  let image;
  try {
    image = await decode(file);
  } catch {
    throw new Error(UNREADABLE_PHOTO);
  }
  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  if (!sourceWidth || !sourceHeight) throw new Error(UNREADABLE_PHOTO);
  const { width, height } = fitWithin(sourceWidth, sourceHeight);

  const canvas = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement('canvas'), { width, height });
  const context = canvas.getContext('2d');
  if (!context) throw new Error(UNREADABLE_PHOTO);
  // JPEG has no transparency: a transparent PNG gets a white plate, not black.
  context.fillStyle = '#FFFFFF';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  image.close?.();

  let blob = await toBlob(canvas, PHOTO_QUALITY);
  if (blob.size > MAX_UPLOAD_BYTES) blob = await toBlob(canvas, 0.6);
  if (blob.size > MAX_UPLOAD_BYTES) throw new Error(PHOTO_TOO_LARGE);
  return blob;
}
