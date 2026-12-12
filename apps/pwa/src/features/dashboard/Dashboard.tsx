import { useEffect, useRef } from 'react';
import { navigateTo, routeHref, useRoute } from '../../app/previewRoute';
import { StatusNotice, useBrowserOnline } from '../../components/PreviewNotice';
import { useTrackerState } from '../../lib/useTrackerState';
import { ActiveWorkout } from '../workouts/ActiveWorkout';
import { WorkoutSetup } from '../workouts/WorkoutSetup';
import { WorkoutSummary } from '../workouts/WorkoutSummary';
import { NormalActivity } from './NormalActivity';

export function Dashboard() {
  const route = useRoute();
  const online = useBrowserOnline();
  const tracker = useTrackerState();
  const main = useRef<HTMLElement>(null);
  const canAccessWorkout = online && tracker.esp32Connected;
  const blockedWorkoutRoute =
    !canAccessWorkout &&
    (route.screen === 'workout' || (route.screen === 'active' && !tracker.activeWorkout));
  const effectiveScreen = blockedWorkoutRoute ? 'normal' : route.screen;
  const isTracker = effectiveScreen === 'normal' || effectiveScreen === 'workout';

  useEffect(() => {
    if (tracker.loaded && blockedWorkoutRoute) navigateTo('normal');
  }, [tracker.loaded, blockedWorkoutRoute]);

  useEffect(() => {
    document.title = effectiveScreen === 'summary' ? 'gerak.In — Workout Summary'
      : effectiveScreen === 'active' ? 'gerak.In — Active Workout'
      : effectiveScreen === 'workout' ? 'gerak.In — Workout Setup'
      : 'gerak.In — Tracker';
    main.current?.focus();
  }, [effectiveScreen]);

  const connection = !online ? 'Offline'
    : !tracker.serverConnected ? 'Server offline'
    : tracker.esp32Connected ? 'ESP32 Connected'
    : 'Waiting for ESP32';

  const startWorkout = async () => {
    if (!canAccessWorkout) return;
    // An already-running session is resumed instead of started twice.
    if (tracker.activeWorkout || (await tracker.handleStartWorkout())) navigateTo('active');
  };
  const stopWorkout = async () => {
    if (await tracker.handleStopWorkout()) navigateTo('summary');
  };

  return (
    <>
      <a className="skip-link" href="#main-content" onClick={(event) => {
        event.preventDefault();
        main.current?.focus();
      }}>Skip to tracker</a>
      <div className="app-shell">
        <header className="brand-bar" aria-label="gerak.In">
          <a className="brand" href="#/" aria-label="gerak.In home">gerak.In</a>
          <span className="brand-tagline">EDGE AI FITNESS</span>
        </header>

        <main id="main-content" className={`dashboard screen-${effectiveScreen}`} ref={main} tabIndex={-1}>
          {isTracker && (
            <>
              <div className="tracker-heading">
                <h1>Tracker</h1>
                <span className="connection-badge" role="status">
                  <span className={`connection-dot${tracker.esp32Connected && online ? ' is-connected' : ''}`} aria-hidden="true" />
                  {connection}
                </span>
              </div>
              <nav className="mode-selector" aria-label="Tracking mode">
                <a className={`mode-option${effectiveScreen === 'normal' ? ' is-selected' : ''}`} href={routeHref('normal')} aria-current={effectiveScreen === 'normal' ? 'page' : undefined}>Normal Mode</a>
                {canAccessWorkout ? (
                  <a className={`mode-option${effectiveScreen === 'workout' ? ' is-selected' : ''}`} href={routeHref('workout')} aria-current={effectiveScreen === 'workout' ? 'page' : undefined}>Workout Mode</a>
                ) : (
                  <button type="button" className="mode-option is-disabled" disabled aria-disabled="true" title="Connect ESP32 to access Workout Mode">Workout Mode</button>
                )}
              </nav>
            </>
          )}
          {effectiveScreen === 'normal' && <NormalActivity device={tracker.device} esp32Connected={tracker.esp32Connected} />}
          {effectiveScreen === 'workout' && <WorkoutSetup busy={tracker.busy} canStart={canAccessWorkout} resuming={tracker.activeWorkout !== null} onStart={startWorkout} />}
          {effectiveScreen === 'active' && (
            <ActiveWorkout
              workout={tracker.activeWorkout}
              device={tracker.device}
              elapsed={tracker.elapsed}
              esp32Connected={tracker.esp32Connected}
              busy={tracker.busy}
              onStop={stopWorkout}
            />
          )}
          {effectiveScreen === 'summary' && <WorkoutSummary workout={tracker.lastWorkout} />}
        </main>

        <div className="preview-area"><StatusNotice online={online} error={tracker.error} /></div>
        <footer className="app-footer">Made for movement. Built on the edge.</footer>
      </div>
    </>
  );
}
