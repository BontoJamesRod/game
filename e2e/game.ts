// Shared fixture: opens the game and reads the engine through the read-only
// probe that `?debug` exposes (see src/game.ts).

import { type Locator, type Page, test as base, expect } from '@playwright/test';
import { Phase, S } from '../src/abi';
import { toScreen } from '../src/view';

export { expect, Phase, S };

/** For waits on something the game does in its own time, such as a run ending. */
export const LONG = 90_000;

export type ModeKey = 'classic' | 'rush' | 'hunter' | 'zen';

export class GameDriver {
  readonly errors: string[] = [];

  constructor(readonly page: Page) {
    page.on('pageerror', (e) => this.errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') this.errors.push(m.text());
    });
  }

  /** Few particles, so software WebGL keeps up. They are cosmetic. */
  async open(): Promise<void> {
    await this.page.goto('/?debug&particles=1000');
    await expect(this.page.locator('body')).toHaveClass(/ready/);
  }

  $(id: string): Locator {
    return this.page.locator(`#${id}`);
  }

  modeButton(mode: ModeKey): Locator {
    return this.page.locator(`.btn.mode[data-mode="${mode}"]`);
  }

  async play(mode: ModeKey = 'classic'): Promise<void> {
    await this.modeButton(mode).click();
    await this.$('btn-play').click();
    await this.expectScreen('play');
  }

  /** Starts the daily from the keyboard, so no pointer is steering. */
  async playDailyUntouched(): Promise<void> {
    await this.$('btn-daily').focus();
    await this.page.keyboard.press('Enter');
    await this.expectScreen('play');
  }

  read(index: number): Promise<number> {
    return this.page.evaluate((i) => window.__driftlight!.state()[i]!, index);
  }

  view() {
    return this.page.evaluate(() => window.__driftlight!.view());
  }

  async expectScreen(name: string, timeout?: number): Promise<void> {
    await expect.poll(() => this.page.evaluate(() => window.__driftlight!.screen()), { timeout }).toBe(name);
  }

  /** The player's position in CSS pixels. */
  async playerOnScreen(): Promise<{ x: number; y: number }> {
    const [view, state] = await this.page.evaluate(() => [window.__driftlight!.view(), window.__driftlight!.state()] as const);
    return toScreen(view, state[S.PLAYER_X]!, state[S.PLAYER_Y]!);
  }

  async expectPlayerNear(x: number, y: number, within = 16): Promise<void> {
    await expect
      .poll(async () => {
        const p = await this.playerOnScreen();
        return Math.hypot(p.x - x, p.y - y);
      })
      .toBeLessThan(within);
  }

  stored(key: string): Promise<string | null> {
    return this.page.evaluate((k) => localStorage.getItem(k), key);
  }
}

/** `game` is already open on the title screen, and fails the test on any page error. */
export const test = base.extend<{ game: GameDriver }>({
  game: async ({ page }, use) => {
    const game = new GameDriver(page);
    await game.open();
    await use(game);
    expect(game.errors, 'errors in the browser console').toEqual([]);
  },
});
