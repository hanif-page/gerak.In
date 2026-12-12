import { useEffect, useState } from 'react';

export function useBrowserOnline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

export function StatusNotice({ online, error }: { online: boolean; error: string | null }) {
  if (online && !error) return null;
  return (
    <aside className="preview-note" aria-label="Connection information">
      {!online && <p className="offline-message" role="status">You're offline. This is a cached interface, not live tracking.</p>}
      {error && <p className="offline-message" role="alert">{error}</p>}
    </aside>
  );
}
