// A request body read with a size limit, before it is parsed.
//
// coach-g used to call req.json() on whatever arrived, so a signed-in client
// could make the function buffer and parse a body of any size before a single
// check ran (open item of the code audit of 29 November 2026, still open on 1
// December). Now the body is refused with 413 once it passes MAX_BODY_BYTES:
// first by its Content-Length header when it states one, otherwise while it is
// read, without reading the rest.
//
// The limit, 256 KB. The largest honest body is a chat request: the app sends
// the last 20 turns (HISTORY_WINDOW), the user's turns are at most 500
// characters, and a coach turn travels at its full length, because its history
// tag covers the whole text; a chat answer is at most 1,024 tokens, a few
// kilobytes even in Arabic or Russian, where a letter is two bytes in UTF-8.
// That stays under about 100 KB, so 256 KB leaves room and still stops a
// megabyte body. A plan, a meal plan or a meal photo request is under 2 KB.
//
// Pure: no Deno, no network. A body that is not JSON throws, as req.json()
// did, so the caller's error handling for that case is unchanged.
//
// Since the security audit of 1 December 2026 (run 3), the two functions that
// run without a Supabase JWT read their bodies through here as well, because
// any internet caller reaches them: stripe-webhook reads its raw text before
// the signature check (readTextBody, MAX_WEBHOOK_BYTES), and strava-auth reads
// its JSON before the session check (readJsonBody, MAX_SMALL_BODY_BYTES).

export const MAX_BODY_BYTES = 256 * 1024;
/** A Stripe event for one subscription line is a few kilobytes; 1 MB leaves room for expanded objects. */
export const MAX_WEBHOOK_BYTES = 1024 * 1024;
/** strava-auth bodies carry an action, a code, and a state. */
export const MAX_SMALL_BODY_BYTES = 16 * 1024;

export type BodyRead = { tooLarge: true } | { tooLarge: false; value: unknown };
export type TextRead = { tooLarge: true } | { tooLarge: false; text: string };

/** The body's bytes, or null once it is over `maxBytes` (the rest is not read). */
async function readCapped(req: Request, maxBytes: number): Promise<Uint8Array | null> {
  const declared = req.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    await req.body?.cancel().catch(() => {});
    return null;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** The request's JSON body, or `{ tooLarge: true }` when it is over `maxBytes` bytes. */
export async function readJsonBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<BodyRead> {
  const bytes = await readCapped(req, maxBytes);
  if (bytes === null) return { tooLarge: true };
  return { tooLarge: false, value: JSON.parse(new TextDecoder().decode(bytes)) };
}

/**
 * The request's body as text, decoded as UTF-8 exactly as req.text() decodes
 * it (so a Stripe signature computed over the raw body still matches), or
 * `{ tooLarge: true }` when it is over `maxBytes` bytes.
 */
export async function readTextBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<TextRead> {
  const bytes = await readCapped(req, maxBytes);
  if (bytes === null) return { tooLarge: true };
  return { tooLarge: false, text: new TextDecoder().decode(bytes) };
}
