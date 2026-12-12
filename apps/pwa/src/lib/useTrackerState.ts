import {
  SOCKET_EVENTS,
  type DeviceState,
  type WorkoutSummary,
  type WorkoutUpdateEvent,
} from '@gerak-in/contracts';
import { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import {
  API_BASE,
  fetchActiveWorkout,
  fetchDeviceStatus,
  fetchLatestCompletedWorkout,
  startWorkout,
  stopWorkout,
} from './api';

/** The ESP32 posts about every 2 s; no telemetry for this long means it is not connected. */
const DEVICE_STALE_MS = 10_000;

export function formatElapsed(startIso: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(startIso)) / 1000));
  const mm = Math.floor(seconds / 60);
  return `${String(mm).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Live tracker state: authoritative HTTP fetches plus Socket.IO updates from the backend. */
export function useTrackerState() {
  const [device, setDevice] = useState<DeviceState | null>(null);
  const [activeWorkout, setActiveWorkout] = useState<WorkoutSummary | null>(null);
  const [lastWorkout, setLastWorkout] = useState<WorkoutSummary | null>(null);
  const [serverConnected, setServerConnected] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Sockets are not durable: refetch the authoritative state on every (re)connect.
    const refresh = async () => {
      try {
        const [state, active, completed] = await Promise.all([
          fetchDeviceStatus(),
          fetchActiveWorkout(),
          fetchLatestCompletedWorkout(),
        ]);
        if (cancelled) return;
        setDevice(state);
        setActiveWorkout(active);
        setLastWorkout(completed);
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not reach the server');
      } finally {
        if (!cancelled) setLoaded(true);
      }
    };

    const socket = io(API_BASE || undefined);
    socket.on('connect', () => {
      setServerConnected(true);
      void refresh();
    });
    socket.on('disconnect', () => setServerConnected(false));
    socket.on(SOCKET_EVENTS.deviceStateUpdate, (state: DeviceState) => setDevice(state));
    socket.on(SOCKET_EVENTS.workoutUpdate, (event: WorkoutUpdateEvent) => {
      if (event.kind === 'telemetry') {
        if (event.deviceState) setDevice(event.deviceState);
        if (event.activeWorkout) setActiveWorkout(event.activeWorkout);
      } else if (event.kind === 'workout_started') {
        setActiveWorkout(event.workout);
      } else {
        setActiveWorkout(null);
        setLastWorkout(event.workout);
      }
    });
    void refresh();

    return () => {
      cancelled = true;
      socket.close();
    };
  }, []);

  const handleStartWorkout = useCallback(async () => {
    setBusy(true);
    try {
      setActiveWorkout(await startWorkout());
      setError(null);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the workout');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const handleStopWorkout = useCallback(async () => {
    if (!activeWorkout) return false;
    setBusy(true);
    try {
      setLastWorkout(await stopWorkout(activeWorkout.id));
      setActiveWorkout(null);
      setError(null);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not stop the workout');
      return false;
    } finally {
      setBusy(false);
    }
  }, [activeWorkout]);

  const esp32Connected =
    serverConnected &&
    device?.lastSeenAt != null &&
    now - Date.parse(device.lastSeenAt) <= DEVICE_STALE_MS;

  return {
    device,
    activeWorkout,
    lastWorkout,
    serverConnected,
    esp32Connected,
    loaded,
    elapsed: activeWorkout ? formatElapsed(activeWorkout.startTime, now) : '00:00',
    busy,
    error,
    handleStartWorkout,
    handleStopWorkout,
  };
}

export type TrackerState = ReturnType<typeof useTrackerState>;
