import type { WorkoutSummary as Summary } from '@gerak-in/contracts';
import { routeHref } from '../../app/previewRoute';
import check from '../../assets/icons/check.svg';
import flag from '../../assets/icons/flag.svg';

export function WorkoutSummary({ workout }: { workout: Summary | null }) {
  if (!workout) {
    return (
      <section className="workout-summary" aria-labelledby="workout-summary-heading">
        <h1 id="workout-summary-heading">No saved workout yet</h1>
        <div className="bottom-action workout-bottom-action">
          <a className="primary-button workout-action" href={routeHref('normal')}>Return to Dashboard</a>
        </div>
      </section>
    );
  }

  return (
    <section className="workout-summary" aria-labelledby="workout-summary-heading">
      <h1 id="workout-summary-heading">Workout Summary</h1>

      <div className="workout-complete">
        <div className="workout-complete-icon">
          <img src={check} width={40} height={40} alt="" />
        </div>
        <p>Saved to server</p>
      </div>

      <section className="workout-summary-card" aria-labelledby="workout-completed-heading">
        <header className="workout-summary-card-header">
          <h2 id="workout-completed-heading">Session Completed</h2>
          <img src={flag} width={22} height={22} alt="" />
        </header>
        <div className="workout-summary-divider" />
        <div className="workout-summary-totals">
          <p>Total Reps: {workout.repetitions} (Squats {workout.squatReps} · Jumping Jacks {workout.jumpingJackReps})</p>
          <p>Estimated Calories: {workout.calories ?? '0.0'} kcal</p>
          <p>Duration: {workout.duration}</p>
        </div>
        <div className="workout-summary-divider" />
        <p className="workout-average-confidence">
          Average Model Confidence: {workout.confidenceScore === null ? 'N/A' : `${workout.confidenceScore}%`}
        </p>
      </section>

      <div className="bottom-action workout-bottom-action">
        <a className="primary-button workout-action" href={routeHref('normal')}>Return to Dashboard</a>
      </div>
    </section>
  );
}
