// Sanity check: can the whole migration be applied with plpgsql EXECUTE of one multi-statement string?
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
const sql = await readFile(new URL('../supabase/migrations/20261202000000_game_core.sql', import.meta.url), 'utf8');
const db = new PGlite();
await db.exec(`create function pg_temp_run(t text) returns void language plpgsql as $$ begin execute t; end $$;`);
await db.query('select pg_temp_run($1)', [sql]);
const r = await db.query(`select (select count(*) from pg_tables where schemaname='game')::int as tables,
  (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'game\\_%')::int as rpcs`);
console.log(JSON.stringify(r.rows[0]));
