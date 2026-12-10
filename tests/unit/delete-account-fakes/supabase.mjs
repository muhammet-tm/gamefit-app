// Stand-in for `npm:@supabase/supabase-js` when delete-account runs under Node
// (tests/unit/reauth.test.ts). Every call is recorded in
// globalThis.__deleteAccount.trace; nothing here touches a network.
//
// tests/unit/audit-edge-2026-12-10.test.ts runs create-checkout and
// strava-auth on it too, and sets three optional fields on the state (left
// unset, everything behaves as it did before):
//   profileError    returned as the error of a profile read (maybeSingle)
//   storageObjects  full object paths in the meal-photo bucket, listed by
//                   folder like Supabase Storage (folders have id null) and
//                   deleted by remove()
//   storageError    returned as the error of every list()
//
// and one more for strava-auth's per-user limit (held migrations of
// 11 December 2026):
//   rpcResult       what rpc() returns, { data, error }; unset, every call
//                   is allowed ({ data: true, error: null })

const state = () => globalThis.__deleteAccount;

/** The entries directly under `prefix`, folders included, sorted by name as Storage sorts them. */
function listLevel(objects, prefix) {
  const level = new Map();
  for (const full of objects) {
    if (!full.startsWith(`${prefix}/`)) continue;
    const [name, ...rest] = full.slice(prefix.length + 1).split('/');
    if (rest.length > 0) level.set(name, { name, id: null });
    else if (!level.has(name)) level.set(name, { name, id: `obj:${full}` });
  }
  return [...level.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function createClient(_url, key, options) {
  const authorization = options?.global?.headers?.Authorization;
  return {
    auth: {
      async getUser() {
        const s = state();
        s.trace.push(['auth.getUser', key === s.env.SUPABASE_ANON_KEY ? 'anon' : 'other', authorization === s.authorization]);
        return s.user
          ? { data: { user: s.user }, error: null }
          : { data: { user: null }, error: { message: 'invalid token' } };
      },
      admin: {
        async deleteUser(id) {
          state().trace.push(['auth.admin.deleteUser', id]);
          return { error: null };
        },
      },
    },
    async rpc(name, args) {
      const s = state();
      s.trace.push(['rpc', name, args]);
      return s.rpcResult ?? { data: true, error: null };
    },
    from(table) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        update(values) {
          state().trace.push(['from.update', table, values]);
          return chain;
        },
        async single() {
          const s = state();
          s.trace.push(['from', table]);
          return s.profile ? { data: s.profile, error: null } : { data: null, error: { code: 'PGRST116' } };
        },
        // No row is not an error here, as in PostgREST.
        async maybeSingle() {
          const s = state();
          s.trace.push(['from', table]);
          if (s.profileError) return { data: null, error: s.profileError };
          return { data: s.profile ?? null, error: null };
        },
      };
      return chain;
    },
    storage: {
      from: (bucket) => ({
        async list(prefix, options) {
          const s = state();
          s.trace.push(['storage.list', bucket, prefix]);
          if (s.storageError) return { data: null, error: s.storageError };
          const entries = listLevel(s.storageObjects ?? [], prefix);
          const offset = options?.offset ?? 0;
          const limit = options?.limit ?? 100;
          return { data: entries.slice(offset, offset + limit), error: null };
        },
        async remove(paths) {
          const s = state();
          s.trace.push(['storage.remove', bucket, paths]);
          const gone = new Set(paths);
          if (s.storageObjects) s.storageObjects = s.storageObjects.filter((p) => !gone.has(p));
          return { error: null };
        },
      }),
    },
  };
}

export class SupabaseClient {}
