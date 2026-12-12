import { useSyncExternalStore } from 'react';

export type Screen = 'normal' | 'workout' | 'active' | 'summary';

export interface Route {
  screen: Screen;
}

export function parseRoute(hash: string): Route {
  const [path] = hash.replace(/^#/, '').split('?');
  const screen: Screen = path === '/workout' ? 'workout'
    : path === '/active' ? 'active'
    : path === '/summary' ? 'summary'
    : 'normal';
  return { screen };
}

export function routeHref(screen: Screen): string {
  return screen === 'normal' ? '#/' : `#/${screen}`;
}

export function navigateTo(screen: Screen): void {
  window.location.hash = routeHref(screen);
}

const subscribe = (callback: () => void) => {
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
};
const getSnapshot = () => window.location.hash;

// Hash links preserve direct links and browser history without server-side routes.
export function useRoute(): Route {
  return parseRoute(useSyncExternalStore(subscribe, getSnapshot, () => '#/'));
}
