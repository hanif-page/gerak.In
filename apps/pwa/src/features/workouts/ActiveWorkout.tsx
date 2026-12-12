import type { DeviceState, WorkoutSummary } from '@gerak-in/contracts';
import { routeHref } from '../../app/previewRoute';
import activity from '../../assets/icons/activity.svg';
import sparkles from '../../assets/icons/sparkles.svg';

interface ActiveWorkoutProps {
  workout: WorkoutSummary | null;
  device: DeviceState | null;
  elapsed: string;
  esp32Connected: boolean;
  busy: boolean;
  onStop: () => void;
}

const RECOGNIZED = {
  squat: 'SQUAT',
  'jumping-jack': 'JUMPING JACKS',
  walking: 'WALKING',
  rest: 'REST',
} as const;

function deviceStatus(device: DeviceState | null, esp32Connected: boolean): string {
  if (!esp32Connected) return 'WAITING FOR ESP32 TELEMETRY';
  if (device?.commandStatus === 'timed_out') return 'ESP32 RESPONSE TIMED OUT';
  if (device?.commandStatus === 'pending') return 'SYNCING WITH ESP32...';
  return 'ESP32 CONNECTED · TINYML AUTO-DETECT';
}

export function ActiveWorkout({ workout, device, elapsed, esp32Connected, busy, onStop }: ActiveWorkoutProps) {
  if (!workout) {
    return (
      <section className="workout-active" aria-labelledby="workout-active-heading">
        <h1 id="workout-active-heading">No active workout</h1>
        <div className="bottom-action workout-bottom-action">
          <a className="primary-button workout-action" href={routeHref('workout')}>Go to Workout Setup</a>
        </div>
      </section>
    );
  }

  const inWorkout = esp32Connected && device?.acknowledgedMode === 'workout';
  const recognized = inWorkout && device?.acknowledgedExercise ? RECOGNIZED[device.acknowledgedExercise] : '—';
  const confidence = inWorkout ? device?.confidenceScore ?? null : null;

  return (
    <section className="workout-active" aria-labelledby="workout-active-heading">
      <header className="workout-session-header">
        <div className="workout-session-top">
          <h1 id="workout-active-heading">
            <img src={activity} width={22} height={22} alt="" />
            Workout Session Active
          </h1>
          <span className="workout-inference">AI Inference On</span>
        </div>
        <p className="workout-preview-status">{deviceStatus(device, esp32Connected)}</p>
      </header>

      <div className="workout-recognition">
        <h2>{recognized}</h2>
        <p className="workout-confidence">
          <img src={sparkles} width={16} height={16} alt="" />
          AI Confidence: {confidence === null ? 'N/A' : `${confidence}%`}
        </p>
      </div>

      <div className="workout-counter">
        <p className="workout-repetitions">{workout.repetitions}</p>
        <p className="workout-repetitions-label">REPETITIONS</p>
        <p className="workout-rep-breakdown">Squats: {workout.squatReps} · Jumping Jacks: {workout.jumpingJackReps}</p>
      </div>

      <dl className="workout-stats">
        <div>
          <dt>Estimated Calories</dt>
          <dd>{workout.calories ?? '0.0'} <span>kcal</span></dd>
        </div>
        <div>
          <dt>Steps</dt>
          <dd>{(device?.dailySteps ?? 0).toLocaleString('en-US')}</dd>
        </div>
        <div>
          <dt>Session Time</dt>
          <dd>{elapsed}</dd>
        </div>
      </dl>

      <div className="bottom-action workout-bottom-action">
        <button type="button" className="outline-button workout-action workout-stop" onClick={onStop} disabled={busy}>
          Stop &amp; Save Workout
        </button>
      </div>
    </section>
  );
}
