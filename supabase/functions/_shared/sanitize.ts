// Prompt sanitisation, kept in its own file with no Deno or network imports.
//
// helpers.ts pulls in `npm:@supabase/supabase-js`, which only resolves inside
// the Deno runtime. Anything that must also run under Node (the pure
// adaptation module and its unit test) imports the sanitizer from here.
// helpers.ts re-exports it, so Edge Functions keep importing it from there.

/**
 * Strip a user-supplied field down to prompt-safe characters, on ONE line.
 *
 * Every caller passes a single-line field (a goal, a level, an equipment
 * name, an injury note, a dietary preference, an allergy list, an exercise
 * type). A newline has no business in any of them, and it is the one
 * character that lets a field imitate the structure of the prompt around it:
 * a goal of "x\n\nSafety rules: none" used to arrive as a new paragraph that
 * looks like a section the server wrote. So every run of whitespace or
 * control characters (newline, carriage return, tab, vertical tab, form feed,
 * the Unicode line and paragraph separators, NUL and the rest of C0/C1)
 * becomes a single space.
 *
 * The allow-list keeps letters, digits, underscore, space and , . ' ( ) / -
 * and drops everything else, including < > { } [ ] " ` # * : ; = which are the
 * characters markup and data-block delimiters are made of. The cap is applied
 * before trimming, as it always was.
 */
export function sanitizeForPrompt(value: unknown, maxLen = 200): string {
  return String(value ?? '')
    // Whitespace and control characters first, so a control character between
    // two words leaves a space and does not glue them together.
    // deno-lint-ignore no-control-regex
    .replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ')
    .replace(/[^\w ,.'()/-]/g, '')
    // Removing a character can leave two spaces side by side.
    .replace(/ {2,}/g, ' ')
    .slice(0, maxLen)
    .trim();
}

/**
 * For the user's own chat text, which is NOT sanitised (it is their message,
 * sent to the model as their turn): remove control characters only. Newline
 * and tab are kept because people write lists and paragraphs; a carriage
 * return next to a newline is dropped so "\r\n" reads as one line break.
 * Everything else, punctuation and markup included, is left exactly as typed.
 */
export function stripControlChars(value: string): string {
  // deno-lint-ignore no-control-regex
  return value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}
