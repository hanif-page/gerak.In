import { describe, expect, it } from '@jest/globals';
import {
  validateSetDesiredState,
  validateStartWorkout,
  validateStopWorkout,
  validateTelemetry,
} from '@gerak-in/contracts';
import { loadConfig } from '../../src/config/index.js';
import telemetry from '../fixtures/telemetry.json' with { type: 'json' };

describe('validateTelemetry', () => {
  it('accepts a workout payload', () => {
    const r = validateTelemetry(telemetry.workout);
    expect(r.ok).toBe(true);
  });

  it('accepts a normal-mode payload with rest/walking and null confidence', () => {
    for (const exercise of ['rest', 'walking']) {
      const r = validateTelemetry({ ...telemetry.normal, exercise });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.value.confidenceScore).toBeNull();
        expect(r.value.exercise).toBe(exercise);
      }
    }
  });

  it('defaults a missing exercise to rest and missing confidence/counters in normal mode', () => {
    const { exercise: _e, confidenceScore: _c, steps: _s, ...rest } = telemetry.normal;
    const r = validateTelemetry(rest);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.exercise).toBe('rest');
      expect(r.value.confidenceScore).toBeNull();
      expect(r.value.steps).toBe(0);
      expect(r.value.repetitions).toBeNull();
    }
  });

  it('derives workout repetitions from squat + jumping-jack reps when omitted', () => {
    const { repetitions: _r, ...rest } = telemetry.workout;
    const r = validateTelemetry({ ...rest, squatReps: 4, jumpingJackReps: 6 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.repetitions).toBe(10);
  });

  it.each([
    ['non-object body', 'nope'],
    ['bad mode', { ...telemetry.workout, mode: 'sprint' }],
    ['unknown exercise', { ...telemetry.workout, exercise: 'burpee' }],
    ['retired push-up exercise', { ...telemetry.workout, exercise: 'push-up' }],
    ['confidence > 100', { ...telemetry.workout, confidenceScore: 140 }],
    ['confidence < 0', { ...telemetry.workout, confidenceScore: -1 }],
    ['confidence not a number', { ...telemetry.workout, confidenceScore: '80' }],
    ['normal mode with a confidence score', { ...telemetry.normal, confidenceScore: 50 }],
    ['normal mode with squat', { ...telemetry.normal, exercise: 'squat' }],
    ['normal mode with jumping-jack', { ...telemetry.normal, exercise: 'jumping-jack' }],
    ['workout mode without exercise', { ...telemetry.workout, exercise: null }],
    ['negative steps', { ...telemetry.workout, steps: -1 }],
    ['fractional reps', { ...telemetry.workout, squatReps: 1.5 }],
    ['bad timestamp', { ...telemetry.workout, timestamp: 'yesterday' }],
    ['timestamp without timezone', { ...telemetry.workout, timestamp: '2026-12-11T08:00:00' }],
    ['eventId not matching deviceId', { ...telemetry.workout, eventId: 'other-1' }],
    ['eventId without counter', { ...telemetry.workout, eventId: 'esp32-test-001-x' }],
    ['wrong protocol version', { ...telemetry.workout, protocolVersion: 'v2' }],
    ['missing protocol version', { ...telemetry.workout, protocolVersion: undefined }],
    ['bad deviceId characters', { ...telemetry.workout, deviceId: 'bad id!', eventId: 'bad id!-1' }],
  ])('rejects %s', (_name, body) => {
    expect(validateTelemetry(body).ok).toBe(false);
  });

  it('accepts every workout-mode label', () => {
    for (const exercise of ['rest', 'walking', 'jumping-jack', 'squat']) {
      expect(validateTelemetry({ ...telemetry.workout, exercise }).ok).toBe(true);
    }
  });
});

describe('workout / device validators', () => {
  it('validateStartWorkout', () => {
    expect(validateStartWorkout({ deviceId: 'd1', exercise: 'squat' }).ok).toBe(true);
    expect(validateStartWorkout({ deviceId: 'd1', exercise: 'walking' }).ok).toBe(false);
    const auto = validateStartWorkout({ deviceId: 'd1' });
    expect(auto.ok && auto.value.exercise).toBe('auto');
    expect(validateStartWorkout({}).ok).toBe(false);
  });

  it('validateStopWorkout allows an empty body and validates repetitions', () => {
    expect(validateStopWorkout(undefined).ok).toBe(true);
    expect(validateStopWorkout({}).ok).toBe(true);
    expect(validateStopWorkout({ repetitions: 12 }).ok).toBe(true);
    expect(validateStopWorkout({ repetitions: -1 }).ok).toBe(false);
    expect(validateStopWorkout({ repetitions: 1.5 }).ok).toBe(false);
    expect(validateStopWorkout({ squatReps: 3, jumpingJackReps: 4 }).ok).toBe(true);
    expect(validateStopWorkout({ squatReps: -2 }).ok).toBe(false);
  });

  it('validateSetDesiredState enforces mode/exercise pairing', () => {
    expect(
      validateSetDesiredState({ deviceId: 'd1', desiredMode: 'workout', desiredExercise: 'rest' }).ok,
    ).toBe(true);
    expect(validateSetDesiredState({ deviceId: 'd1', desiredMode: 'normal' }).ok).toBe(true);
    expect(
      validateSetDesiredState({ deviceId: 'd1', desiredMode: 'normal', desiredExercise: 'rest' }).ok,
    ).toBe(false);
    const auto = validateSetDesiredState({ deviceId: 'd1', desiredMode: 'workout' });
    expect(auto.ok && auto.value.desiredExercise).toBe('auto');
    expect(
      validateSetDesiredState({ deviceId: 'd1', desiredMode: 'workout', desiredExercise: 'push-up' }).ok,
    ).toBe(false);
  });
});

describe('loadConfig', () => {
  const base = { MONGODB_URI: 'mongodb://localhost:27017/gerak_in', DEMO_WEIGHT_KG: '70' };

  it('applies defaults', () => {
    const c = loadConfig(base);
    expect(c.PORT).toBe(3000);
    expect(c.PROTOCOL_VERSION).toBe('v1');
    expect(c.NODE_ENV).toBe('development');
    expect(c.CORS_ORIGINS.length).toBeGreaterThan(0);
  });

  it('fails fast without MONGODB_URI', () => {
    expect(() => loadConfig({ DEMO_WEIGHT_KG: '70' })).toThrow(/MONGODB_URI/);
  });

  it('fails without a valid DEMO_WEIGHT_KG', () => {
    expect(() => loadConfig({ MONGODB_URI: base.MONGODB_URI })).toThrow(/DEMO_WEIGHT_KG/);
    expect(() => loadConfig({ ...base, DEMO_WEIGHT_KG: '-5' })).toThrow(/DEMO_WEIGHT_KG/);
  });

  it('rejects a non-v1 protocol version', () => {
    expect(() => loadConfig({ ...base, PROTOCOL_VERSION: 'v9' })).toThrow(/PROTOCOL_VERSION/);
  });
});
