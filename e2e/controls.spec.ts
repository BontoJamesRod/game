import type { Page } from '@playwright/test';
import { LONG, S, expect, test } from './game';

test('the light follows the mouse and a click fires a pulse', async ({ game, page }) => {
  await game.play();
  await page.mouse.move(250, 180);
  await game.expectPlayerNear(250, 180);
  await expect.poll(() => game.read(S.PULSE_READY)).toBe(1);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => game.read(S.RING_BASE + 2)).toBeGreaterThan(0);
});

test('Space still pulses after clicking the speaker', async ({ game, page }) => {
  await game.play('rush');
  await game.$('btn-mute').click();
  await expect(game.$('btn-mute')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect.poll(() => game.read(S.RING_BASE + 2)).toBeGreaterThan(0);
  await expect(game.$('btn-mute')).toHaveAttribute('aria-pressed', 'true');
});

test('holding Escape pauses once', async ({ game, page }) => {
  await game.play();
  for (let i = 0; i < 4; i++) await page.keyboard.down('Escape'); // repeats, like a held key
  await page.keyboard.up('Escape');
  await game.expectScreen('pause');
});

test('quitting from pause keeps a new best score', async ({ game, page }) => {
  await game.play('rush'); // no lives, so sweeping for sparks cannot end the run
  let i = 0;
  await expect
    .poll(
      async () => {
        const a = i++ * 0.35;
        await page.mouse.move(400 + Math.cos(a) * 300, 250 + Math.sin(a * 1.7) * 180);
        return game.read(S.SCORE);
      },
      { intervals: [80], timeout: LONG },
    )
    .toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await game.expectScreen('pause');
  const score = await game.read(S.SCORE);
  await game.$('btn-quit').click();
  await game.expectScreen('menu');
  expect(await game.stored('driftlight:best:rush')).toBe(String(score));
  await expect(game.$('menu-best-value')).toHaveText(score.toLocaleString('en-US'));
});

/** A standard-mapping controller that the test holds the buttons of. */
async function plugInPad(page: Page) {
  await page.evaluate(() => {
    const pad = {
      id: 'Test Pad', index: 0, mapping: 'standard', connected: true, timestamp: 0,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    };
    Object.assign(window, { testPad: pad });
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [pad] });
    window.dispatchEvent(new Event('gamepadconnected'));
  });
  const set = (button: number, pressed: boolean) =>
    page.evaluate(
      async ([b, p]) => {
        const pad = (window as unknown as { testPad: { buttons: Array<{ pressed: boolean }> } }).testPad;
        pad.buttons[b as number]!.pressed = p as boolean;
        // The game polls once a frame; two frames guarantee that it has looked.
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      },
      [button, pressed] as const,
    );
  return {
    press: async (button: number) => {
      await set(button, true);
      await set(button, false);
    },
    stick: (x: number, y: number) =>
      page.evaluate(([x, y]) => {
        (window as unknown as { testPad: { axes: number[] } }).testPad.axes.splice(0, 2, x!, y!);
      }, [x, y]),
  };
}

test('a controller can start, steer, pulse, pause and resume', async ({ game, page }) => {
  const [A, B, START] = [0, 1, 9];
  const pad = await plugInPad(page);
  await expect(page.locator('body')).toHaveAttribute('data-input', 'gamepad');
  await expect(page.locator('.hint-pad').first()).toBeVisible();
  await expect(page.locator('.hint-kbm').first()).toBeHidden();
  await game.settled('menu');
  for (const [width, height] of [[844, 390], [740, 331], [800, 500]] as const) {
    await page.setViewportSize({ width, height }); // a phone in a clip-on controller
    await expect(page.locator('.hint-pad').first()).toBeVisible();
    expect(await game.layoutProblems('menu'), `controller hints at ${width}x${height}`).toEqual([]);
  }

  await pad.press(A);
  await game.expectScreen('play');
  const from = await game.playerOnScreen();
  await pad.stick(1, 0);
  await expect.poll(async () => (await game.playerOnScreen()).x).toBeGreaterThan(from.x + 60);
  await pad.stick(0, 0);
  await expect.poll(() => game.read(S.PULSE_READY)).toBe(1);
  await pad.press(A);
  await expect.poll(() => game.read(S.RING_BASE + 2)).toBeGreaterThan(0);

  await pad.press(START);
  await game.expectScreen('pause');
  await expect(game.$('btn-resume')).toBeFocused();
  await pad.press(B);
  await game.expectScreen('play');
});
