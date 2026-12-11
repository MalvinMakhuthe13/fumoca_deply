/**
 * Supabase stand-in for when the library can't be loaded from any CDN.
 * Kept apart from supabaseClient.js so it can be tested without a network.
 */
/**
 * A stand-in client for when the library can't be loaded: every call chains
 * and resolves to { data, error } with an "offline" error, the way Supabase
 * calls do, so callers that check `error` behave and nothing throws on load.
 */
export function offlineClient(reason = 'The database is not reachable right now (Supabase library failed to load).') {
  const error = Object.assign(new Error(reason), { code: 'FUMOCA_OFFLINE' });
  const result = () => ({ data: null, error, count: null, status: 0 });
  const session = () => ({ data: { session: null, user: null }, error });
  const chain = () => new Proxy(function () {}, {
    get(_, prop) {
      if (prop === 'then') return (ok, fail) => Promise.resolve(result()).then(ok, fail);
      if (prop === 'catch' || prop === 'finally') return (fn) => Promise.resolve(result())[prop](fn);
      return chain();
    },
    apply() { return chain(); },
  });
  const auth = {
    getSession: async () => session(),
    getUser: async () => session(),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => ({ error: null }),
  };
  return new Proxy({ offline: true, auth: new Proxy(auth, { get: (t, p) => (p in t ? t[p] : async () => ({ data: null, error })) }) }, {
    get(t, p) { return p in t ? t[p] : chain(); },
  });
}
