// Which theme to show, and remembering the switch (app audit of 10 December
// 2026, finding 16).
//
// The switch on the dashboard changed the theme for the visit only: nothing
// was stored, and profiles.theme_preference, which the profile already
// carries, was never read. Every launch started from the device's setting.
//
// Now the switch stores the choice in this browser and writes it to the
// profile. On launch the stored choice wins. Without one, the device's
// setting is used, except that a profile saying 'light' carries a choice made
// on another device. A profile saying 'dark' is not applied on its own,
// because 'dark' is also the column's default (20260706120001_schema.sql):
// it cannot tell a player who chose dark from one who never touched the
// switch, and the second kind should keep their device's setting.
//
// Kept free of imports so the unit tests can load it in plain Node.

export const THEME_KEY = 'gf_theme';

const isTheme = (value) => value === 'dark' || value === 'light';

/** The theme stored in this browser, or null. Never throws. */
export function readStoredTheme(storage) {
  try {
    const value = storage?.getItem(THEME_KEY);
    return isTheme(value) ? value : null;
  } catch (_) {
    return null;
  }
}

/** Stores the theme in this browser. Never throws. */
export function storeTheme(storage, theme) {
  if (!isTheme(theme)) return;
  try {
    storage?.setItem(THEME_KEY, theme);
  } catch (_) { /* private mode or quota: the profile still has it */ }
}

/** The theme to start with, before the profile has loaded. */
export function initialTheme({ stored, prefersDark }) {
  if (isTheme(stored)) return stored;
  return prefersDark === false ? 'light' : 'dark';
}

/** The theme once the profile has loaded. */
export function themeAfterLoad({ stored, profileTheme, current }) {
  if (isTheme(stored)) return stored;
  if (profileTheme === 'light') return 'light';
  return current;
}
