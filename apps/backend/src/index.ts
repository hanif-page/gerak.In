export { createApp, type AppDeps } from './app.js';
export { loadConfig, ConfigError, type AppConfig } from './config/index.js';
export { connectDb, disconnectDb, initIndexes } from './db/connection.js';
export { startServer } from './server.js';
export { createRealtime, createNoopRealtime, type Realtime } from './realtime/socket.js';
