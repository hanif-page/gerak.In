import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { validateTelemetry } from '@gerak-in/contracts';
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';

// Jest runs with cwd = apps/backend
const contracts = resolve(process.cwd(), '../../packages/contracts');
const readJson = (p: string) => JSON.parse(readFileSync(resolve(contracts, p), 'utf8'));

const ajv = new Ajv({ allErrors: true, strict: false });
(addFormats as unknown as (a: Ajv) => void)(ajv);
const telemetrySchema = ajv.compile(readJson('schemas/telemetry.schema.json'));
const workoutSchema = ajv.compile(readJson('schemas/workout.schema.json'));

describe('telemetry.schema.json', () => {
  it.each(['telemetry.valid.json', 'telemetry.normal.valid.json'])('accepts examples/%s', (f) => {
    const example = readJson(`examples/${f}`);
    expect(telemetrySchema(example)).toBe(true);
    expect(validateTelemetry(example).ok).toBe(true); // runtime validator agrees
  });

  it('rejects examples/telemetry.invalid.json in both the schema and the validator', () => {
    const example = readJson('examples/telemetry.invalid.json');
    expect(telemetrySchema(example)).toBe(false);
    expect(validateTelemetry(example).ok).toBe(false);
  });

  it('rejects squat in normal mode', () => {
    const base = readJson('examples/telemetry.normal.valid.json');
    expect(telemetrySchema({ ...base, exercise: 'squat' })).toBe(false);
  });

  it('requires null confidence in normal mode', () => {
    const base = readJson('examples/telemetry.normal.valid.json');
    expect(telemetrySchema({ ...base, confidenceScore: 80 })).toBe(false);
  });
});

describe('workout.schema.json', () => {
  it('accepts a completed summary and an active one', () => {
    const completed = {
      id: '65a1b2c3d4e5f60718293a4b',
      deviceId: 'esp32-001',
      exercise: 'auto',
      repetitions: 20,
      squatReps: 12,
      jumpingJackReps: 8,
      duration: '10:00',
      calories: '13.3',
      confidenceScore: 78,
      startTime: '2026-12-11T08:00:00Z',
      endTime: '2026-12-11T08:10:00Z',
      status: 'completed',
    };
    expect(workoutSchema(completed)).toBe(true);
    expect(
      workoutSchema({ ...completed, calories: null, endTime: null, confidenceScore: null, status: 'active' }),
    ).toBe(true);
  });

  it('rejects unknown exercise labels', () => {
    expect(workoutSchema({ exercise: 'push-up' })).toBe(false);
  });
});
