// Stand-in for `npm:@supabase/supabase-js` when coach-g runs under Node.
// coach-g-harness.mjs points the import here and supplies the behaviour
// through globalThis.__coachG.state. Nothing in this file touches a network.

/** A PostgREST-style query builder: every method chains, awaiting it runs it. */
function builder(table) {
  const calls = [];
  const run = () => {
    const state = globalThis.__coachG.state;
    state.trace.push(['query', table, calls]);
    return Promise.resolve(state.query(table, calls));
  };
  const proxy = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return (resolve, reject) => run().then(resolve, reject);
      if (typeof prop !== 'string') return undefined;
      return (...args) => {
        // An AbortSignal is not data; record that one was passed, not which.
        calls.push([prop, ...args.map((a) => (a instanceof AbortSignal ? '[AbortSignal]' : a))]);
        return proxy;
      };
    },
  });
  return proxy;
}

export function createClient(_url, _key, _options) {
  return {
    auth: {
      async getUser() {
        const { user } = globalThis.__coachG.state;
        return user
          ? { data: { user }, error: null }
          : { data: { user: null }, error: { message: 'invalid token' } };
      },
    },
    from: (table) => builder(table),
    async rpc(name, args) {
      const state = globalThis.__coachG.state;
      state.trace.push(['rpc', name, args]);
      return state.rpc(name, args);
    },
    storage: {
      from: (bucket) => ({
        async download(path) {
          const state = globalThis.__coachG.state;
          state.trace.push(['download', bucket, path]);
          return state.download(path);
        },
      }),
    },
  };
}

export class SupabaseClient {}
