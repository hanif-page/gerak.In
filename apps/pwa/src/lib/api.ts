import type { DeviceState, StopWorkoutPayload, WorkoutSummary } from '@gerak-in/contracts';

/** Empty by default: requests go through the Vite dev proxy (or the same origin in production). */
export const API_BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/$/, '');
export const DEFAULT_DEVICE_ID = (import.meta.env.VITE_DEVICE_ID as string | undefined) || 'esp32-001';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) message = body.error.message;
    } catch {
      // keep the generic message
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export const fetchDeviceStatus = (deviceId = DEFAULT_DEVICE_ID) =>
  request<DeviceState>(`/api/device-status?deviceId=${encodeURIComponent(deviceId)}`);

export async function fetchActiveWorkout(deviceId = DEFAULT_DEVICE_ID): Promise<WorkoutSummary | null> {
  const list = await request<WorkoutSummary[]>(
    `/api/workouts?deviceId=${encodeURIComponent(deviceId)}&status=active&limit=1`,
  );
  return list[0] ?? null;
}

export async function fetchLatestCompletedWorkout(
  deviceId = DEFAULT_DEVICE_ID,
): Promise<WorkoutSummary | null> {
  const list = await request<WorkoutSummary[]>(
    `/api/workouts?deviceId=${encodeURIComponent(deviceId)}&status=completed&limit=1`,
  );
  return list[0] ?? null;
}

/** Starts a TinyML auto-detect workout; the ESP32 switches to workout mode on its next poll. */
export const startWorkout = (deviceId = DEFAULT_DEVICE_ID) =>
  request<WorkoutSummary>('/api/workouts', {
    method: 'POST',
    body: JSON.stringify({ deviceId, exercise: 'auto' }),
  });

export const stopWorkout = (id: string, body: StopWorkoutPayload = {}) =>
  request<WorkoutSummary>(`/api/workouts/${id}/stop`, { method: 'POST', body: JSON.stringify(body) });
