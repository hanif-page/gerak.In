import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';

/** Minimal emit surface so services stay testable without a real Socket.IO server. */
export interface Realtime {
  emit(event: string, payload: unknown): void;
  close(): Promise<void>;
}

export function createNoopRealtime(): Realtime {
  return { emit: () => undefined, close: async () => undefined };
}

/**
 * Socket.IO is the backend -> PWA channel. No auth in this prototype, so every
 * connected client receives every event. Sockets are not durable: clients must
 * refetch over HTTP after reconnecting.
 */
export function createRealtime(
  httpServer: HttpServer,
  corsOrigins: string[],
): Realtime & { io: Server } {
  const io = new Server(httpServer, {
    cors: { origin: corsOrigins.includes('*') ? true : corsOrigins },
    serveClient: false,
  });

  return {
    io,
    emit: (event, payload) => {
      io.emit(event, payload);
    },
    // io.close() also closes the attached HTTP server.
    close: () => new Promise<void>((resolve) => void io.close(() => resolve())),
  };
}
