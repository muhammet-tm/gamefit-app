// Stand-in for `npm:@supabase/supabase-js` when delete-account runs under Node
// (tests/unit/reauth.test.ts). Every call is recorded in
// globalThis.__deleteAccount.trace; nothing here touches a network.

const state = () => globalThis.__deleteAccount;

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
    from(table) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        async single() {
          const s = state();
          s.trace.push(['from', table]);
          return s.profile ? { data: s.profile, error: null } : { data: null, error: { code: 'PGRST116' } };
        },
      };
      return chain;
    },
    storage: {
      from: (bucket) => ({
        async list(prefix) {
          state().trace.push(['storage.list', bucket, prefix]);
          return { data: [], error: null };
        },
        async remove(paths) {
          state().trace.push(['storage.remove', bucket, paths]);
          return { error: null };
        },
      }),
    },
  };
}

export class SupabaseClient {}
