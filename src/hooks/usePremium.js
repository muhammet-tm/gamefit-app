// Premium as the server sees it, for any screen that shows Premium.
// The rules and the fallback are in src/lib/premiumStatus.js.
import { useEffect, useSyncExternalStore } from 'react';
import { invokeFunction } from '@/api/supabase';
import { useGameFit } from '@/lib/GameFitContext';
import { createPremiumStatusStore, premiumView } from '@/lib/premiumStatus';

// A GET, so it reads and writes nothing. Ten seconds, then the record is shown.
const store = createPremiumStatusStore(
  () => invokeFunction('billing', undefined, undefined, { method: 'GET', timeout: 10_000 }),
);

/**
 * { isPremium, manageable, from }.
 *
 * The answer is keyed by account and by account_type, so when the webhook
 * changes the record (a checkout, a cancellation) and the profile is read
 * again, the server is asked again.
 */
export function usePremium() {
  const { user } = useGameFit();
  const key = user.id ? `${user.id}:${user.account_type}` : null;
  const live = useSyncExternalStore(store.subscribe, () => store.get(key));

  useEffect(() => {
    if (key) store.load(key);
  }, [key]);

  return premiumView(live, user.account_type);
}
