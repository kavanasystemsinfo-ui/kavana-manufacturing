import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getInitialAuth } from './sesion-inicial.js';
import { copiaCaducadaAlAbrir } from './demo-copia.js';

function sesion(role: string, tenantId: number, dura = 3600): void {
  const payload = btoa(JSON.stringify({ sub: 'u1', role, tenant_id: tenantId, exp: Date.now() / 1000 + dura }));
  localStorage.setItem('kavana_dev_token', `x.${payload}.x`);
}

describe('getInitialAuth: sesión guardada y enlaces ?demo=', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => window.history.replaceState({}, '', '/'));

  it('sin enlace, recupera la sesión del token', () => {
    sesion('supervisor', 100);
    expect(getInitialAuth()).toMatchObject({ role: 'supervisor', tenantId: '100' });
  });

  it.each(['/?demo=supervisor', '/demo?demo=supervisor'])('%s cambia de rol aunque haya sesión de la demo', (url) => {
    window.history.replaceState({}, '', url);
    sesion('operario', 100);
    expect(getInitialAuth()).toBeNull();
    expect(localStorage.getItem('kavana_dev_token')).toBeNull();
  });

  it.each([
    ['la sesión es de una empresa real', '/?demo=supervisor', 7],
    ['el enlace es de otra planta', '/megalux?demo=supervisor', 100],
    ['el rol no existe', '/?demo=jefazo', 100],
  ])('no toca la sesión si %s', (_n, url, planta) => {
    window.history.replaceState({}, '', url);
    sesion('operario', planta);
    expect(getInitialAuth()).toMatchObject({ role: 'operario' });
  });

  it('en una copia de la demo, el enlace también cambia de papel y conserva el pase', () => {
    window.history.replaceState({}, '', '/?demo=supervisor');
    sesion('operario', 1_000_000_007);
    localStorage.setItem('kavana_demo_pase', 'p.s');
    expect(getInitialAuth()).toBeNull();
    expect(localStorage.getItem('kavana_demo_pase')).toBe('p.s');
  });

  it('solo avisa de copia caducada si la sesión muerta era de una copia', () => {
    sesion('operario', 7, -10);
    getInitialAuth();
    expect(copiaCaducadaAlAbrir()).toBe(false);
    sesion('operario', 1_000_000_007, -10);
    expect(getInitialAuth()).toBeNull();
    expect(copiaCaducadaAlAbrir()).toBe(true);
  });

  it('un token caducado no da sesión', () => {
    sesion('operario', 100, -10);
    expect(getInitialAuth()).toBeNull();
  });
});
