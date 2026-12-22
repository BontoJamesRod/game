import { MODES } from '../src/modes';
import { type ModeKey, expect, test } from './game';

const WINDOWS = [
  { width: 1280, height: 720 },
  { width: 1024, height: 600 },
  { width: 390, height: 844 },
  { width: 320, height: 568 },
];

for (const size of WINDOWS) {
  test(`the title screen fits ${size.width}x${size.height} in every mode`, async ({ game, page }) => {
    await page.setViewportSize(size);
    for (const mode of MODES) {
      await game.modeButton(mode.key).click();
      const overflow = await game.$('screen-menu').evaluate((n) => ({
        x: n.scrollWidth - n.clientWidth,
        y: n.scrollHeight - n.clientHeight,
      }));
      expect(overflow, mode.name).toEqual({ x: 0, y: 0 });
    }
  });
}

test('picking a mode explains it and is remembered', async ({ game, page }) => {
  await game.modeButton('hunter').click();
  await expect(game.$('menu-lede')).toContainText('shards run from you');
  await expect(game.modeButton('hunter')).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(game.modeButton('hunter')).toHaveAttribute('aria-pressed', 'true');
  await expect(game.modeButton('classic')).toHaveAttribute('aria-pressed', 'false');
});

test('settings apply at once and survive a reload', async ({ game, page }) => {
  await game.$('btn-settings').click();
  await game.expectScreen('settings');
  await expect(game.$('btn-quality')).toContainText('High');
  await game.$('btn-quality').click();
  await game.$('btn-shake').click();
  await expect(game.$('btn-quality')).toContainText('Ultra');
  await expect(game.$('btn-shake')).toContainText('Off');
  await page.keyboard.press('Escape');
  await game.expectScreen('menu');
  await page.reload();
  await game.$('btn-settings').click();
  await expect(game.$('btn-quality')).toContainText('Ultra');
  await expect(game.$('btn-shake')).toContainText('Off');
});

test('quality changes the number of particles', async ({ game, page }) => {
  await page.goto('/?debug'); // without the fixed budget the other tests use
  const count = async () => Number((await game.$('menu-count').innerText()).replace(/,/g, ''));
  await expect.poll(count).toBeGreaterThan(0);
  const high = await count();
  await game.$('btn-settings').click();
  await game.$('btn-quality').click(); // High -> Ultra
  await expect.poll(count).toBe(Math.round(high * 1.8));
});

test('every mode has a button', async ({ game }) => {
  const keys = await game.page.locator('.btn.mode').evaluateAll((nodes) => nodes.map((n) => (n as HTMLElement).dataset.mode as ModeKey));
  expect(keys).toEqual(MODES.map((m) => m.key));
});
