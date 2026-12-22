import { GameDriver, LONG, S, expect, test } from './game';

// The daily's rules depend on the date, so every test plays the same day.
const DAY = '2026-12-22'; // Overcharged
const NOON = new Date(`${DAY}T12:00:00Z`);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NOON);
});

test('the card shows the day, its rule and a countdown', async ({ game, page }) => {
  await page.reload(); // the fixture opened the page before the clock was set
  await expect(game.$('daily-date')).toHaveText(DAY);
  await expect(game.$('daily-mutator')).toHaveText('Overcharged');
  await expect(game.$('daily-countdown')).toHaveText('New challenge in 12:00:00');
});

test('a finished daily can be copied and keeps its own best', async ({ game, page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await game.playDailyUntouched();
  await expect(game.$('hud-mode')).toHaveText('Daily · Overcharged');
  await game.expectScreen('over', LONG);
  await expect(game.$('over-mode')).toHaveText(`Daily · ${DAY} · Overcharged`);
  await game.settled('over');
  for (const [width, height] of [[844, 390], [740, 290], [568, 320], [390, 664], [800, 500]] as const) {
    await page.setViewportSize({ width, height });
    expect(await game.layoutProblems('over'), `game over at ${width}x${height}`).toEqual([]);
  }
  await game.$('btn-share').click();
  await expect(game.$('btn-share')).toHaveText('Copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(`Driftlight daily ${DAY} · Overcharged`);
  const score = await game.read(S.SCORE);
  expect(copied).toContain(`Score ${score.toLocaleString('en-US')}`);
  expect(await game.stored(`driftlight:daily:${DAY}`)).toBe(score > 0 ? String(score) : null);
  expect(await game.stored('driftlight:best')).toBeNull();
});

test('the run is the same in every window', async ({ browser }) => {
  // Nobody steers, so the engine's state at a given engine time depends on
  // the simulation alone. Small windows keep software rendering quick.
  const shapes = [
    { width: 195, height: 422 },
    { width: 320, height: 180 },
    { width: 240, height: 240 },
  ];
  const watched = [S.SCORE, S.HEALTH, S.ENERGY, S.PLAYER_X, S.PLAYER_Y, S.SHARDS_ACTIVE, S.MAX_HEALTH];
  const logs = await Promise.all(
    shapes.map(async (viewport) => {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      await page.clock.setFixedTime(NOON);
      const game = new GameDriver(page);
      await game.open();
      await page.evaluate(
        ({ watched, TIME, PHASE }) => {
          const log: Record<string, string> = {};
          Object.assign(window, { runLog: log });
          const record = () => {
            const s = window.__driftlight!.state();
            if (s[PHASE] === 1) log[s[TIME]!.toFixed(4)] = watched.map((i) => s[i]).join();
            requestAnimationFrame(record);
          };
          record();
        },
        { watched, TIME: S.TIME, PHASE: S.PHASE },
      );
      await game.playDailyUntouched();
      expect((await game.view()).arena).toEqual({ width: 1280, height: 720 });
      await expect.poll(() => game.read(S.TIME), { timeout: LONG }).toBeGreaterThan(5);
      const log = await page.evaluate(() => (window as unknown as { runLog: Record<string, string> }).runLog);
      expect(game.errors).toEqual([]);
      await context.close();
      return log;
    }),
  );
  // Frames land on different steps in each window; compare the moments they share.
  const seen = new Map<string, Set<string>>();
  const visits = new Map<string, number>();
  for (const log of logs) {
    for (const [time, state] of Object.entries(log)) {
      seen.set(time, (seen.get(time) ?? new Set()).add(state));
      visits.set(time, (visits.get(time) ?? 0) + 1);
    }
  }
  const shared = [...visits].filter(([, n]) => n > 1).map(([time]) => time);
  expect(shared.length).toBeGreaterThan(5);
  expect(shared.filter((time) => seen.get(time)!.size > 1)).toEqual([]);
});

test('an upright window turns the arena, and right is still right', async ({ game, page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await game.playDailyUntouched();
  expect((await game.view()).turned).toBe(true);
  const from = await game.playerOnScreen();
  await page.keyboard.down('KeyD');
  await expect.poll(async () => (await game.playerOnScreen()).x).toBeGreaterThan(from.x + 40);
  await page.keyboard.up('KeyD');
  expect(Math.abs((await game.playerOnScreen()).y - from.y)).toBeLessThan(5);
  await page.mouse.move(120, 200);
  await game.expectPlayerNear(120, 200);

  await page.setViewportSize({ width: 700, height: 390 });
  await expect.poll(async () => (await game.view()).turned).toBe(false);
  await page.keyboard.press('Escape');
  await game.$('btn-quit').click();
  await expect.poll(async () => (await game.view()).arena).toEqual({ width: 700, height: 390 });
});
