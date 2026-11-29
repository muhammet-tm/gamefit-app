// Stand-in for `npm:@supabase/supabase-js` when stripe-webhook runs under
// Node. The only call the webhook makes is rpc('apply_stripe_event', ...);
// the test decides what it does through globalThis.__webhook.rpc (usually: run
// the real SQL function in PGlite, as the service role).
export function createClient(_url, _key, _options) {
  return {
    async rpc(name, params) {
      return globalThis.__webhook.rpc(name, params);
    },
  };
}

export class SupabaseClient {}
