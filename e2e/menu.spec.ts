import { MUTATORS, mutatorFor } from '../src/daily';
import { MODES } from '../src/modes';
import { type ModeKey, expect, test } from './game';

const WINDOWS = [
  { width: 1280, height: 720 },
  { width: 1024, height: 600 },
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  // Phones held sideways, with and without the browser's own bars.
  { width: 844, height: 390 },
  { width: 740, height: 290 },
  { width: 667, height: 310 },
  { width: 568, height: 320 },
];

/** A day whose daily rule takes the most words to explain. */
const WORDIEST_DAY = (() => {
  const longest = Math.max(...MUTATORS.map((m) => m.description.length));
  for (let day = 1; ; day++) {
    const key = `2026-12-${String(day).padStart(2, '0')}`;
    if (day > 31 || MUTATORS[mutatorFor(key)]!.description.length === longest) return key;
  }
})();

for (const size of WINDOWS) {
  test(`the title screen fits ${size.width}x${size.height} in every mode`, async ({ game, page }) => {
    // The fullest menu: the day with the longest rule, and long best scores.
    await page.clock.setFixedTime(new Date(`${WORDIEST_DAY}T12:00:00Z`));
    await page.evaluate((day) => {
      for (const key of ['best', 'best:rush', 'best:hunter', `daily:${day}`]) localStorage.setItem(`driftlight:${key}`, '1284500');
    }, WORDIEST_DAY);
    await game.resize(size.width, size.height);
    await page.reload();
    await expect(game.$('daily-best')).toHaveText('1,284,500');
    await game.settled('menu');
    const playTops = new Set<number>();
    for (const mode of MODES) {
      await game.modeButton(mode.key).click();
      expect(await game.layoutProblems('menu'), mode.name).toEqual([]);
      playTops.add(Math.round((await game.$('btn-play').boundingBox())!.y));
    }
    expect(playTops.size, 'Play stays put while browsing modes').toBe(1);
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
