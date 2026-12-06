// Public client configuration for the /game module.
//
// Both values below are PUBLIC by design (Supabase "anon"/"publishable" key). Real protection is in the
// database: tables are not exposed and every RPC checks a player join-token or an admin session itself.
// NEVER put a service_role / secret key here.
//
//   supabaseUrl : e.g. "https://abcdefgh.supabase.co"
//                 Leave "" to use the same-origin dev server (dev/server.mjs, PGlite) at /rest/v1.
//   supabaseKey : the project's anon / publishable key.
export const CONFIG = {
  supabaseUrl: 'https://tokwsptonggqsixwyufu.supabase.co',
  supabaseKey: 'sb_publishable_bFtJorkV7ZQV81OFtwaUvw_dLB2xgvt',
  defaultEvent: 'formal',
  artwork: 'nativity',        // which painting the big screen shows: 'nativity' | 'vanloo'  (see artwork.js)
};

