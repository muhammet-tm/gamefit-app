// Which bottom-navigation tab a URL lights up. Opening /train, /coach or
// /avatar by link or reload used to leave Home highlighted, because the active
// tab started at 'dashboard' and never read the URL.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { tabForPath, NAV_TABS } = await import('../../src/lib/tabRoutes.js');

describe('tabForPath', () => {
  it('maps each tab root to its tab', () => {
    for (const tab of NAV_TABS) assert.equal(tabForPath(`/${tab}`), tab);
  });

  it('maps a nested path, a trailing slash, a query or a hash to the same tab', () => {
    assert.equal(tabForPath('/train/'), 'train');
    assert.equal(tabForPath('/coach/plan'), 'coach');
    assert.equal(tabForPath('/profile?premium=success'), 'profile');
    assert.equal(tabForPath('/avatar#shop'), 'avatar');
  });

  it('returns null for screens that are not a tab, so the previous tab stays lit', () => {
    for (const p of ['/', '/login', '/leaderboard', '/premium', '/monthly-summary', '/marketplace', '/no-such-page']) {
      assert.equal(tabForPath(p), null, p);
    }
  });

  it('does not match a tab name that is only a prefix of the segment', () => {
    assert.equal(tabForPath('/trainers'), null);
    assert.equal(tabForPath('/coaching'), null);
  });

  it('returns null for anything that is not a path string', () => {
    assert.equal(tabForPath(undefined), null);
    assert.equal(tabForPath(null), null);
    assert.equal(tabForPath(''), null);
  });
});
