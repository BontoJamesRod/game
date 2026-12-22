import type { Page } from '@playwright/test';
import { LONG, expect, test } from './game';

/** Counts canvas pixels by colour, with the HUD and menus hidden. */
async function pixels(page: Page) {
  const style = await page.addStyleTag({ content: 'body > :not(#stage) { visibility: hidden !important; }' });
  const png = await page.screenshot();
  await style.evaluate((n) => (n as HTMLElement).remove());
  return page.evaluate(async (base64) => {
    const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const n = { bright: 0, gold: 0, rose: 0, green: 0 };
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
      if (r + g + b > 330) n.bright++;
      if (r > 150 && r > g + 20 && g > b + 30) n.gold++;
      if (r > 120 && r > g + 50 && b > g + 10) n.rose++;
      if (g > 110 && g > r + 40 && g > b + 30) n.green++;
    }
    return n;
  }, png.toString('base64'));
}

test('the title screen draws glowing particles and gold sparks', async ({ page, game }) => {
  await game.expectScreen('menu');
  await expect.poll(async () => (await pixels(page)).bright).toBeGreaterThan(200);
  await expect.poll(async () => (await pixels(page)).gold).toBeGreaterThan(50);
});

test('shards are red when they hunt and green when they are prey', async ({ game, page }) => {
  await game.play('rush');
  await expect.poll(async () => (await pixels(page)).rose, { timeout: LONG }).toBeGreaterThan(100);
  expect((await pixels(page)).green).toBeLessThan(20);
  await page.keyboard.press('Escape');
  await game.$('btn-quit').click();
  await game.play('hunter');
  await expect.poll(async () => (await pixels(page)).green, { timeout: LONG }).toBeGreaterThan(100);
  expect((await pixels(page)).rose).toBeLessThan(20);
});

test('drawing resumes after the GPU context is lost', async ({ game, page }) => {
  await game.expectScreen('menu');
  await page.evaluate(async () => {
    const gl = (document.getElementById('stage') as HTMLCanvasElement).getContext('webgl2')!;
    const ext = gl.getExtension('WEBGL_lose_context')!;
    ext.loseContext();
    await new Promise((done) => setTimeout(done, 200));
    ext.restoreContext();
  });
  await expect.poll(async () => (await pixels(page)).bright).toBeGreaterThan(200);
});

test('a browser without WebGL2 gets a clear message', async ({ browser }) => {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.goto('/');
  await expect(page.locator('#screen-fatal')).toBeVisible();
  await expect(page.locator('#screen-fatal')).toContainText('WebGL2');
  await page.close();
});
