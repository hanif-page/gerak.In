import { describe, expect, it } from 'vitest';
import { parseRoute, routeHref } from './previewRoute';

describe('hash routes', () => {
  it.each(['', '#/', '#/unknown', '#main-content'])('uses normal mode for %s', (hash) => {
    expect(parseRoute(hash)).toEqual({ screen: 'normal' });
  });

  it.each(['workout', 'active', 'summary'] as const)('round-trips %s', (screen) => {
    expect(parseRoute(routeHref(screen))).toEqual({ screen });
  });

  it('ignores legacy query parameters', () => {
    expect(parseRoute('#/workout?exercise=push-up')).toEqual({ screen: 'workout' });
  });
});
