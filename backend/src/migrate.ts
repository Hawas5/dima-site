import { loadConfig } from './config.js';
import { createPostgresDb, runMigrations } from './db.js';

const config = loadConfig();
const db = createPostgresDb(config);
try {
  const applied = await runMigrations(db);
  console.log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Database is already up to date');
} finally {
  await db.close();
}
