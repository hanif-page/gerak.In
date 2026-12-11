import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { loadConfig, type AppConfig } from '../src/config/index.js';
import { connectDb, disconnectDb, initIndexes } from '../src/db/connection.js';
import type { Realtime } from '../src/realtime/socket.js';
import '../src/modules/telemetry/model.js';
import '../src/modules/devices/model.js';
import '../src/modules/workouts/model.js';

export async function startTestDb(): Promise<MongoMemoryServer> {
  const mongod = await MongoMemoryServer.create();
  await connectDb(mongod.getUri('gerak_in_test'));
  await initIndexes();
  return mongod;
}

export async function stopTestDb(mongod: MongoMemoryServer): Promise<void> {
  await disconnectDb();
  await mongod.stop();
}

export async function clearDb(): Promise<void> {
  await Promise.all(Object.values(mongoose.models).map((m) => m.deleteMany({})));
}

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/gerak_in_test',
    DEMO_WEIGHT_KG: '70',
    ...overrides,
  });
}

/** Records emitted Socket.IO events instead of sending them. */
export class FakeRealtime implements Realtime {
  events: { event: string; payload: any }[] = [];
  emit(event: string, payload: unknown): void {
    this.events.push({ event, payload });
  }
  async close(): Promise<void> {}
  of(event: string) {
    return this.events.filter((e) => e.event === event).map((e) => e.payload);
  }
  reset() {
    this.events = [];
  }
}
