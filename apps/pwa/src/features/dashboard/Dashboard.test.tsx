import type { DeviceState, WorkoutSummary } from '@gerak-in/contracts';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dashboard } from './Dashboard';

type Handler = (payload?: unknown) => void;
const handlers = new Map<string, Handler>();
vi.mock('socket.io-client', () => ({
  io: () => ({
    on: (event: string, handler: Handler) => void handlers.set(event, handler),
    close: vi.fn(),
  }),
}));

const device = (over: Partial<DeviceState> = {}): DeviceState => ({
  deviceId: 'esp32-001',
  desiredMode: 'normal',
  desiredExercise: null,
  acknowledgedMode: 'normal',
  acknowledgedExercise: 'rest',
  acknowledgedAt: new Date().toISOString(),
  lastSeenAt: new Date().toISOString(),
  commandStatus: 'synced',
  command: null,
  updatedAt: new Date().toISOString(),
  dailySteps: 4120,
  dailyCalories: '185.0',
  confidenceScore: null,
  squatReps: 0,
  jumpingJackReps: 0,
  ...over,
});

const workout = (over: Partial<WorkoutSummary> = {}): WorkoutSummary => ({
  id: 'w1',
  deviceId: 'esp32-001',
  exercise: 'auto',
  repetitions: 0,
  squatReps: 0,
  jumpingJackReps: 0,
  duration: '00:00',
  calories: '0.0',
  confidenceScore: null,
  startTime: new Date().toISOString(),
  endTime: null,
  status: 'active',
  ...over,
});

let fetchMock: ReturnType<typeof vi.fn>;
let state: { device: DeviceState; active: WorkoutSummary[]; completed: WorkoutSummary[] };

function mockBackend() {
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.startsWith('/api/device-status')) return json(state.device);
    if (url.startsWith('/api/workouts') && init?.method === 'POST' && url.endsWith('/stop')) {
      return json(workout({ status: 'completed', repetitions: 5, squatReps: 3, jumpingJackReps: 2, calories: '1.2', confidenceScore: 91, duration: '01:00' }));
    }
    if (url.startsWith('/api/workouts') && init?.method === 'POST') return json(workout(), 201);
    if (url.includes('status=active')) return json(state.active);
    if (url.includes('status=completed')) return json(state.completed);
    return json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
}

async function openApp(hash = '#/') {
  window.history.replaceState(null, '', `/${hash}`);
  render(<Dashboard />);
  await act(async () => handlers.get('connect')?.());
}

beforeEach(() => {
  handlers.clear();
  state = { device: device(), active: [], completed: [] };
  mockBackend();
});
afterEach(() => vi.unstubAllGlobals());

describe('normal mode (live ESP32 data)', () => {
  it('shows steps, calories and status from the backend, with no preview toggle', async () => {
    await openApp();
    expect(await screen.findByText('4,120')).toBeInTheDocument();
    expect(screen.getByText('185.0')).toBeInTheDocument();
    expect(screen.getByText('Current Status: Rest')).toBeInTheDocument();
    expect(screen.getByText('ESP32 Connected')).toBeInTheDocument();
    expect(screen.queryByText('Preview sensor state')).not.toBeInTheDocument();
    expect(screen.queryByText(/Sample data only/)).not.toBeInTheDocument();
  });

  it('updates live from Socket.IO telemetry', async () => {
    await openApp();
    await screen.findByText('4,120');
    act(() =>
      handlers.get('workoutUpdate')?.({
        kind: 'telemetry',
        deviceState: device({ acknowledgedExercise: 'walking', dailySteps: 4125, dailyCalories: '185.3' }),
        activeWorkout: null,
      }),
    );
    expect(await screen.findByText('Current Status: Walking')).toBeInTheDocument();
    expect(screen.getByText('4,125')).toBeInTheDocument();
  });

  it('reports a waiting ESP32 and blocks Workout Mode when no recent telemetry exists', async () => {
    state.device = device({ lastSeenAt: null, acknowledgedExercise: null });
    await openApp();
    expect(await screen.findByText('Waiting for ESP32')).toBeInTheDocument();
    expect(screen.getByText('Current Status: Waiting for ESP32...')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Workout Mode' })).toBeDisabled();
  });

  it('redirects #/workout and #/active back to #/ when ESP32 is not connected', async () => {
    state.device = device({ lastSeenAt: null, acknowledgedExercise: null });
    await openApp('#/workout');
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    expect(screen.queryByRole('heading', { name: 'Choose your exercise' })).not.toBeInTheDocument();
    expect(screen.getByText('Current Status: Waiting for ESP32...')).toBeInTheDocument();

    window.history.replaceState(null, '', '/#/active');
    act(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    expect(screen.queryByRole('heading', { name: 'No active workout' })).not.toBeInTheDocument();
  });

  it('shows server offline when the request fails', async () => {
    fetchMock.mockRejectedValue(new Error('Failed to fetch'));
    await openApp();
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch');
  });
});

describe('workout mode', () => {
  it('offers only Auto-Detect (TinyML)', async () => {
    await openApp('#/workout');
    expect(await screen.findByRole('heading', { name: 'Choose your exercise' })).toBeInTheDocument();
    expect(screen.getByLabelText('Auto-Detect (TinyML)')).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByText('Push-ups')).not.toBeInTheDocument();
    expect(screen.queryByText('Jumping Jacks')).not.toBeInTheDocument();
  });

  it('starts an auto workout, shows live stats, then saves the summary', async () => {
    const user = userEvent.setup();
    await openApp('#/workout');
    await user.click(await screen.findByRole('button', { name: 'Start Active Workout' }));

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toBe('/api/workouts');
    expect(JSON.parse(post?.[1].body)).toEqual({ deviceId: 'esp32-001', exercise: 'auto' });
    expect(await screen.findByRole('heading', { name: 'Workout Session Active' })).toBeInTheDocument();
    expect(screen.getByText('AI Inference On')).toBeInTheDocument();

    act(() =>
      handlers.get('workoutUpdate')?.({
        kind: 'telemetry',
        deviceState: device({
          acknowledgedMode: 'workout',
          acknowledgedExercise: 'squat',
          confidenceScore: 92,
          dailySteps: 4200,
          squatReps: 3,
        }),
        activeWorkout: workout({ repetitions: 3, squatReps: 3, calories: '0.4' }),
      }),
    );
    expect(await screen.findByRole('heading', { name: 'SQUAT' })).toBeInTheDocument();
    expect(screen.getByText('AI Confidence: 92%')).toBeInTheDocument();
    expect(screen.getByText('Squats: 3 · Jumping Jacks: 0')).toBeInTheDocument();
    expect(screen.getByText('4,200')).toBeInTheDocument();
    expect(screen.getByText('0.4')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Stop & Save Workout' }));
    expect(await screen.findByRole('heading', { name: 'Workout Summary' })).toBeInTheDocument();
    expect(screen.getByText('Saved to server')).toBeInTheDocument();
    expect(screen.getByText(/Total Reps: 5/)).toHaveTextContent('Squats 3 · Jumping Jacks 2');
    expect(screen.getByText('Average Model Confidence: 91%')).toBeInTheDocument();
    await waitFor(() => expect(window.location.hash).toBe('#/summary'));
  });

  it('resumes a workout that is already running instead of starting a second one', async () => {
    state.active = [workout({ repetitions: 2, squatReps: 2 })];
    const user = userEvent.setup();
    await openApp('#/workout');
    await user.click(await screen.findByRole('button', { name: 'Resume Active Workout' }));
    expect(await screen.findByRole('heading', { name: 'Workout Session Active' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });
});
