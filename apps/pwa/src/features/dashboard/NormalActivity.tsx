import type { DeviceState } from '@gerak-in/contracts';
import footprints from '../../assets/icons/footprints.svg';
import flame from '../../assets/icons/flame.svg';
import radio from '../../assets/icons/radio.svg';

function statusLabel(device: DeviceState | null, esp32Connected: boolean): string {
  if (!esp32Connected || !device || device.acknowledgedExercise === null) return 'Waiting for ESP32...';
  return device.acknowledgedExercise === 'walking' ? 'Walking' : 'Rest';
}

export function NormalActivity({ device, esp32Connected }: { device: DeviceState | null; esp32Connected: boolean }) {
  const walking = esp32Connected && device?.acknowledgedExercise === 'walking';
  return (
    <>
      <section className="activity-card" aria-labelledby="activity-title">
        <div className="card-heading">
          <h2 id="activity-title">Today's Passive Activity</h2>
          <img src={footprints} width="22" height="22" alt="" />
        </div>
        <p className="step-metric"><span>{(device?.dailySteps ?? 0).toLocaleString('en-US')}</span> <span className="metric-unit">Steps</span></p>
        <div className="metric-divider" />
        <div className="calories-row">
          <div>
            <p className="calorie-metric">{device?.dailyCalories ?? '0.0'} <span className="calorie-unit">kcal</span></p>
            <p className="metric-label">Estimated Daily Calories</p>
          </div>
          <img src={flame} width="28" height="28" alt="" />
        </div>
      </section>

      <section className="sensor-card" aria-labelledby="sensor-title">
        <div className="card-heading">
          <h2 id="sensor-title">Live Sensor Status</h2>
          <img src={radio} width="18" height="18" alt="" />
        </div>
        <p className="current-activity" role="status">
          <span className={`activity-indicator${walking ? ' is-walking' : ''}`} aria-hidden="true"><span /></span>
          <span>Current Status: {statusLabel(device, esp32Connected)}</span>
        </p>
        <p className="sensor-caption">ESP32 · ON-DEVICE MOTION SENSING</p>
      </section>
    </>
  );
}
