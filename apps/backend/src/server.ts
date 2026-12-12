import 'dotenv/config';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config/index.js';
import { connectDb, disconnectDb, initIndexes } from './db/connection.js';
import { createRealtime } from './realtime/socket.js';

export async function startServer() {
  const config = loadConfig();

  await connectDb(config.MONGODB_URI);
  await initIndexes();

  const server = createServer();
  const realtime = createRealtime(server, config.CORS_ORIGINS);
  const app = createApp({ config, realtime });
  server.on('request', (req, res) => {
    // Socket.IO attaches its own request listener; keep Express from answering /socket.io/* with 404.
    if (req.url?.startsWith('/socket.io')) return;
    app(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    const HOST = process.env.HOST || '0.0.0.0';
    server.once('error', reject);
    server.listen(config.PORT, HOST, resolve);
  });
  console.log(`[server] listening on http://${config.HOST}:${config.PORT} (${config.NODE_ENV})`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received, shutting down`);
    await realtime.close(); // also closes the HTTP server
    await disconnectDb();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  return { server, realtime, config };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  startServer().catch((err) => {
    if (err instanceof ConfigError) console.error(err.message);
    else console.error('[server] failed to start:', err);
    process.exit(1);
  });
}
