import cpu from '../../assets/icons/cpu.svg';
import scanLine from '../../assets/icons/scan-line.svg';
import circleCheck from '../../assets/icons/circle-check.svg';
import './workouts.css';

interface WorkoutSetupProps {
  busy: boolean;
  canStart: boolean;
  /** A session is already running on the device; the button resumes it. */
  resuming: boolean;
  onStart: () => void;
}

export function WorkoutSetup({ busy, canStart, resuming, onStart }: WorkoutSetupProps) {
  return (
    <>
      <div className="workout-info">
        <img src={cpu} width={24} height={24} alt="" />
        <p>TinyML on your ESP32 detects squats, jumping jacks, walking and rest automatically. Put on your armband, then start.</p>
      </div>

      <section className="workout-choose" aria-labelledby="workout-choose-heading">
        <h2 id="workout-choose-heading">Choose your exercise</h2>
        <div className="workout-choices" role="group" aria-label="Exercise selection">
          <div className="workout-auto-card" aria-label="Auto-Detect (TinyML)" aria-current="true">
            <img src={scanLine} width={30} height={30} alt="" />
            <span className="workout-auto-copy">
              <strong>Auto-Detect (TinyML)</strong>
              <span>Let your movement decide.</span>
            </span>
            <img src={circleCheck} width={20} height={20} alt="" />
          </div>
        </div>
      </section>

      <div className="bottom-action workout-bottom-action">
        <button type="button" className="primary-button workout-action" onClick={onStart} disabled={busy || !canStart}>
          {resuming ? 'Resume Active Workout' : 'Start Active Workout'}
        </button>
      </div>
    </>
  );
}
