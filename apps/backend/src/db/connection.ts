import mongoose from 'mongoose';

let listenersAttached = false;

function attachListeners(): void {
  if (listenersAttached) return;
  listenersAttached = true;
  const quiet = process.env.NODE_ENV === 'test';
  mongoose.connection.on('connected', () => !quiet && console.log('[db] connected'));
  mongoose.connection.on('disconnected', () => !quiet && console.warn('[db] disconnected'));
  mongoose.connection.on('error', (err) => console.error('[db] error:', err.message));
}

export async function connectDb(uri: string): Promise<typeof mongoose> {
  mongoose.set('strictQuery', true);
  attachListeners();
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  return mongoose;
}

/** Builds indexes (e.g. the unique `eventId` index) for every registered model. */
export async function initIndexes(): Promise<void> {
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
}
