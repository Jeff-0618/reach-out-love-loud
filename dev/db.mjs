// Local stand-in for Supabase: runs the REAL migration SQL inside PGlite (WASM Postgres).
// Used by the dev server and by the automated tests. Never imported by deployed code.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATION = path.join(here, '..', 'supabase', 'migrations', '20261202000000_game_core.sql');
export const DEV_PASSCODE = 'dev-passcode-123456';

export async function createDb({ dataDir } = {}) {
  const db = new PGlite(dataDir);
  await db.waitReady;
  const exists = await db.query(`select to_regclass('game.events') as t`);
  if (!exists.rows[0].t) {
    await db.exec(await readFile(MIGRATION, 'utf8'));
  }

  /** Mimics PostgREST: POST /rest/v1/rpc/<fn> with a JSON body of named params. */
  async function rpc(fn, args = {}) {
    if (!/^game_[a-z_]+$/.test(fn)) throw new Error('unknown function ' + fn);
    const names = Object.keys(args);
    const call = names.map((n, i) => `${n} => $${i + 1}`).join(', ');
    const params = names.map((n) => {
      const v = args[n];
      return v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
    });
    const res = await db.query(`select public.${fn}(${call}) as r`, params);
    return res.rows[0].r;
  }
  return { db, rpc, close: () => db.close() };
}

/** Fresh DB with admin passcode set and the 5-person demo initialised (not yet started). */
export async function createSeededDb({ seed = 'test-seed', dataDir } = {}) {
  const h = await createDb({ dataDir });
  await h.db.query(`select game.set_admin_passcode($1)`, [DEV_PASSCODE]);
  const login = await h.rpc('game_admin_login', { p_passcode: DEV_PASSCODE });
  h.adminToken = login.token;
  const init = await h.rpc('game_admin_init_demo', { p_token: h.adminToken, p_seed: seed, p_confirm: 'INIT' });
  if (!init.ok) throw new Error('demo init failed: ' + JSON.stringify(init));
  h.overview = async (event = 'demo') => h.rpc('game_admin_overview', { p_token: h.adminToken, p_event: event });
  h.start = async (event = 'demo') => h.rpc('game_admin_set_status', { p_token: h.adminToken, p_event: event, p_status: 'running' });
  return h;
}
