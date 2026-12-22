import { test, expect, type Page } from '@playwright/test';

/**
 * Lo que cubría la suite E2E antigua (la de `e2e/` en la raíz, que mockeaba la
 * API) y que valía la pena conservar antes de borrarla: que el tema moderno
 * pinte y que el tercer rol, el administrador, entre y vea su panel. El resto de
 * aquella suite (formulario de login, campos, paneles con datos falsos) ya lo
 * cubre esta suite contra la aplicación real.
 */

const TENANT = 'demo';

async function login(page: Page, usuario: string, password: string) {
  await page.goto('/');
  // El formulario de credenciales está plegado bajo "Tengo cuenta propia"
  await page.getByRole('button', { name: 'Tengo cuenta propia' }).click();
  await page.getByPlaceholder('ej. megalux').fill(TENANT);
  await page.getByPlaceholder('admin').fill(usuario);
  await page.getByPlaceholder('••••••••').fill(password);
  await page.getByRole('button', { name: 'Acceder al Sistema' }).click();
  await page.waitForURL(new RegExp(`/${TENANT}(/|$)`));
}

test.describe('Tema y rol de administración', () => {
  test.setTimeout(60000);

  test('el tema moderno pinta el panel del operario, no solo el clásico', async ({ page }) => {
    await login(page, '1094', 'kavana');
    await expect(page.getByRole('heading', { name: 'Seleccionar Orden' })).toBeVisible();

    // El panel moderno se reconoce por el texto alternativo de su logo («Logo
    // Kavana»; el clásico usa «Logo»), así que esto comprueba que ha repintado de
    // verdad y no se ha quedado el clásico.
    await page.getByRole('button', { name: 'Moderno', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Logo Kavana' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('heading', { name: 'Seleccionar Orden' })).toBeVisible();

    // El tema se recuerda entre sesiones: al recargar sigue en moderno.
    await page.reload();
    await expect(page.getByRole('img', { name: 'Logo Kavana' })).toBeVisible({ timeout: 15000 });
  });

  test('el administrador entra y ve su panel', async ({ page }) => {
    await login(page, 'admin', 'admin123');

    await expect(page.getByRole('heading', { name: 'Panel de Administración' })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByRole('button', { name: 'Usuarios' })).toBeVisible();
  });

  test('al volver a la raíz, el supervisor ve su panel y no el del operario', async ({ page }) => {
    await login(page, '047', 'kavana');
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Panel (de Supervisión|Supervisor)/ })).toBeVisible({ timeout: 15000 });
  });

  for (const diseno of ['Clásico', 'Moderno']) {
    test(`la pestaña Auditoría carga el historial en ${diseno}`, async ({ page }) => {
      await login(page, 'admin', 'admin123');
      await page.getByRole('button', { name: diseno, exact: true }).click();
      await page.getByRole('button', { name: 'Auditoría', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Auditoría de configuración' })).toBeVisible();
      await expect(page.getByText(/No hay cambios de configuración|de \d+ cambios/)).toBeVisible({ timeout: 15000 });
    });
  }

  test('las cifras del Resumen abren su pestaña filtrada y el refresco sigue vivo', async ({ page }) => {
    // El Resumen paraba el refresco de todo el panel al salir de él.
    await login(page, '047', 'kavana');
    await page.getByRole('button', { name: /^Pendientes/ }).click();
    await expect(page.getByRole('button', { name: /ÓRDENES/ })).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: /PUESTOS/ }).click();
    await page.waitForTimeout(1500);
    await page.waitForRequest((r) => /workstations.*status/.test(r.url()), { timeout: 13000 });
  });

  test('en móvil, administración cabe en la pantalla y se llega a todas las secciones', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, 'admin', 'admin123');
    const seccion = page.getByLabel('Sección', { exact: true });
    for (const clave of await seccion.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))) {
      await seccion.selectOption(clave);
      await page.waitForTimeout(400);
      const sobra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(sobra, `la sección ${clave} se sale de la pantalla`).toBeLessThanOrEqual(0);
    }
  });
});
