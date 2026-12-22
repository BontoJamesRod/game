import { Phase, S, expect, test } from './game';

test('Classic shows three lives and ends on the third hit', async ({ game }) => {
  await game.$('btn-play').focus();
  await game.page.keyboard.press('Enter'); // no pointer: the light sits still and is hit
  await game.expectScreen('play');
  await expect(game.page.locator('#hud-health > i')).toHaveCount(3);
  await game.expectScreen('over', 50_000);
  expect(await game.read(S.HEALTH)).toBe(0);
  await expect(game.$('over-title')).toHaveText('The light went out');
  await expect(game.$('btn-share')).toBeHidden();
  await game.$('btn-again').click();
  await game.expectScreen('play');
  expect(await game.read(S.HEALTH)).toBe(3);
});

test('Rush counts down and has no lives', async ({ game }) => {
  await game.play('rush');
  await expect(game.$('hud-wave-label')).toHaveText('Time');
  await expect(game.$('hud-health')).toBeHidden();
  await expect.poll(() => game.read(S.TIME_LEFT)).toBeLessThan(88);
  await expect(game.$('hud-wave')).toHaveText(/^1:[0-2]\d$/);
});

test('Hunter burns out when nothing is caught', async ({ game }) => {
  await game.modeButton('hunter').click();
  await game.$('btn-play').focus();
  await game.page.keyboard.press('Enter');
  await expect(game.$('hud-energy-label')).toHaveText('Light');
  await expect(game.$('hud')).toHaveAttribute('data-warn', 'true', { timeout: 40_000 });
  await game.expectScreen('over', 30_000);
  await expect(game.$('over-title')).toHaveText('The light burned out');
  await expect(game.$('over-shards-label')).toHaveText('Shards caught');
  await game.$('btn-menu').click();
  await game.expectScreen('menu');
  expect(await game.read(S.PHASE)).toBe(Phase.Attract);
});

test('Zen: free pulses, and steering onto a prism sets off a nova', async ({ game, page }) => {
  await game.play('zen');
  await expect(game.$('hud-energy-wrap')).toBeHidden();
  await page.keyboard.press('Space');
  await expect.poll(() => game.read(S.RING_BASE + 2)).toBeGreaterThan(0);
  expect(await game.read(S.ENERGY)).toBe(100);
  await expect.poll(() => game.read(S.PRISM_LIFE), { timeout: 45_000 }).toBeGreaterThan(0);
  await expect
    .poll(
      async () => {
        await page.mouse.move(await game.read(S.PRISM_X), await game.read(S.PRISM_Y));
        return game.$('banner').textContent();
      },
      { intervals: [60] },
    )
    .toBe('Nova');
});
