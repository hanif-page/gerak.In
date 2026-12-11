import {
  SOCKET_EVENTS,
  type WorkoutUpdateEvent,
} from '@gerak-in/contracts';
import type { Realtime } from '../../realtime/socket.js';

/** Emits `workoutUpdate`. Call only AFTER the data has been persisted. */
export function publishWorkoutUpdate(realtime: Realtime, event: WorkoutUpdateEvent): void {
  realtime.emit(SOCKET_EVENTS.workoutUpdate, event);
}
