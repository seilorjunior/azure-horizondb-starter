import { Pool } from 'pg';
import { createApp } from './app.js';
import { tokenVerifier } from './auth.js';
import { authConfig, databaseConfig } from './config.js';
import { databaseErrorCode, logEvent } from './telemetry.js';

const auth = authConfig();
const pool = new Pool(databaseConfig());
pool.on('error', error => { logEvent({ event: 'database_pool_error', code: databaseErrorCode(error) }, 'error'); });
const port = Number(process.env.PORT || '8080');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
const server = createApp(pool, tokenVerifier(auth.tenantId, auth.clientId), auth)
  .listen(port, '0.0.0.0', () => { logEvent({ event: 'server_started', port }); });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => {
      void pool.end().then(() => process.exit(0)).catch(error => {
        logEvent({ event: 'shutdown_failed', code: databaseErrorCode(error) }, 'error');
        process.exit(1);
      });
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
