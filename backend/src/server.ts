import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPostgresDb, runMigrations } from './db.js';

const config = loadConfig();
const db = createPostgresDb(config);

try {
  const applied = await runMigrations(db);
  const app = await buildApp({ db, config, logger: true });
  if (applied.length > 0) app.log.info({ applied }, 'Database migrations applied');

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down');
    await app.close();
    await db.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  console.error(error);
  await db.close().catch(() => undefined);
  process.exit(1);
}
