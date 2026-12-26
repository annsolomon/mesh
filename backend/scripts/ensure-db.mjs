// Makes sure the app database and the *_test database exist (used by nexa.sh). No psql needed.
//   node scripts/ensure-db.mjs <DATABASE_URL> <TEST_DATABASE_URL>
import pg from 'pg';

const [url, testUrl] = process.argv.slice(2);
const nameOf = (u) => decodeURIComponent(new URL(u).pathname.replace(/^\//, ''));
const adminUrl = (u) => { const x = new URL(u); x.pathname = '/postgres'; return x.toString(); };

async function canConnect(u) {
  const c = new pg.Client({ connectionString: u, connectionTimeoutMillis: 3000 });
  try { await c.connect(); await c.end(); return true; } catch (e) { return e; }
}

const first = await canConnect(adminUrl(url));
if (first !== true) {
  const direct = await canConnect(url);
  if (direct !== true) { console.error(`cannot reach Postgres: ${first.message}`); process.exit(2); }
}
const c = new pg.Client({ connectionString: first === true ? adminUrl(url) : url });
await c.connect();
for (const u of [url, testUrl].filter(Boolean)) {
  const name = nameOf(u);
  const { rowCount } = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!rowCount) {
    try {
      await c.query(`CREATE DATABASE "${name.replace(/"/g, '')}"`);
      console.log(`created database ${name}`);
    } catch (e) {
      console.error(`database ${name} is missing and could not be created: ${e.message}`);
      process.exit(3);
    }
  }
}
await c.end();
