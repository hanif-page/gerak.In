import { SOCKET_EVENTS, type DeviceStateUpdateEvent } from '@gerak-in/contracts';
import type { Realtime } from '../../realtime/socket.js';

/** Emits `deviceStateUpdate` after a device state change has been persisted. */
export function publishDeviceStateUpdate(realtime: Realtime, state: DeviceStateUpdateEvent): void {
  realtime.emit(SOCKET_EVENTS.deviceStateUpdate, state);
}
