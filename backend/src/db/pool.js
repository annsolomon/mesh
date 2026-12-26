import pg from 'pg';
import { config } from '../config.js';

// bigint (int8) -> JS number; case_no / seq / ids stay well inside 2^53.
pg.types.setTypeParser(20, (v) => Number(v));

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

export const q = (text, params) => pool.query(text, params);
export const one = async (text, params) => (await pool.query(text, params)).rows[0] ?? null;
export const many = async (text, params) => (await pool.query(text, params)).rows;

/** Run fn inside a transaction. fn receives a client with the same q/one/many helpers. */
export async function tx(fn) {
  const client = await pool.connect();
  const c = {
    q: (t, p) => client.query(t, p),
    one: async (t, p) => (await client.query(t, p)).rows[0] ?? null,
    many: async (t, p) => (await client.query(t, p)).rows,
  };
  try {
    await client.query('BEGIN');
    const out = await fn(c);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
