import { test, expect, type Page } from '@playwright/test';

/**
 * Cada visitante de la demo tiene su copia de la planta: lo que hace uno no lo ve el otro,
 * cambiar de papel no le saca de la suya y, al caducar, la pantalla lo explica.
 */
const aviso = (page: Page) => page.getByRole('note', { name: 'Aviso de la demo' });

async function entrar(page: Page, papel: 'Operario' | 'Supervisor' | 'Administrador') {
  await page.goto('/');
  await page.getByRole('group', { name: 'Roles de demo' }).getByRole('button', { name: new RegExp(papel) }).click();
  await expect(aviso(page)).toContainText('Estás en tu copia de la demo', { timeout: 15000 });
}

/** Llama a la API con la sesión que tiene abierta esa página. */
const api = (page: Page, metodo: string, ruta: string, cuerpo?: unknown) =>
  page.evaluate(async ([m, r, c]) => {
    const res = await fetch(`/api/v1${r}`, {
      method: m as string,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('kavana_dev_token')}` },
      body: c ? JSON.stringify(c) : undefined,
    });
    return { status: res.status, datos: await res.json() };
  }, [metodo, ruta, cuerpo] as const);

test('dos visitantes a la vez no se ven, y cada uno sigue en lo suyo al cambiar de papel', async ({ browser }) => {
  const [ana, luis] = await Promise.all([browser.newContext(), browser.newContext()].map(async (c) => (await c).newPage()));
  await Promise.all([entrar(ana, 'Supervisor'), entrar(luis, 'Supervisor')]);

  const [modelo] = (await api(ana, 'GET', '/manufacturing-models')).datos;
  const [puesto] = (await api(ana, 'GET', '/workstations')).datos;
  const nueva = await api(ana, 'POST', '/orders', { model_id: modelo.id, workstation_id: puesto.id, quantity: 321 });
  expect(nueva.status).toBe(201);

  await ana.getByRole('button', { name: 'Salir' }).click();
  await expect(ana.getByRole('group', { name: 'Roles de demo' })).toBeVisible();
  await entrar(ana, 'Operario');
  const deAna = (await api(ana, 'GET', '/orders/available')).datos as { id: string }[];
  expect(deAna.map((o) => o.id)).toContain(nueva.datos.id);

  expect((await api(luis, 'GET', '/orders')).datos).toEqual([]);
  expect((await api(luis, 'PUT', `/orders/${nueva.datos.id}`, { status: 'completed' })).status).toBe(404);
});

test('si la copia caduca con la pantalla abierta, lo explica y lleva a la entrada', async ({ page }) => {
  await page.clock.install();
  await entrar(page, 'Administrador');
  await page.clock.fastForward('02:00:30');
  await expect(page.getByRole('alert')).toContainText('Tu copia de la demo ha caducado');
  await page.getByRole('button', { name: 'Volver a la entrada' }).click();
  await expect(page.getByRole('group', { name: 'Roles de demo' })).toBeVisible();
});
