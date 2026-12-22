import { afterEach, describe, expect, it } from 'vitest';
import { getTenantFromUrl } from './subdomain.js';

describe('getTenantFromUrl', () => {
  afterEach(() => window.history.replaceState({}, '', '/'));

  it('/login es la pantalla de entrada, no una empresa llamada «login»', () => {
    window.history.replaceState({}, '', '/login');
    expect(getTenantFromUrl()).toBeNull();
  });

  it('/megalux sigue siendo la empresa megalux', () => {
    window.history.replaceState({}, '', '/megalux');
    expect(getTenantFromUrl()).toBe('megalux');
  });
});
