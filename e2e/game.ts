// Shared fixture: opens the game and reads the engine through the read-only
// probe that `?debug` exposes (see src/game.ts).

import { isDeepStrictEqual } from 'node:util';
import { type Locator, type Page, test as base, expect } from '@playwright/test';
import { Phase, S } from '../src/abi';
import { DAILY_ARENA, fitView, toScreen, windowView } from '../src/view';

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

  /**
   * Resizes the window and waits until the game has laid itself out for it.
   * Browsers announce a resize with the next frame they draw, which can take
   * a second in software, and counting frames is no use under a fake clock.
   */
  async resize(width: number, height: number): Promise<void> {
    await this.page.setViewportSize({ width, height });
    const fitted = [windowView(width, height), fitView(width, height, DAILY_ARENA)];
    await expect
      .poll(async () => {
        const view = await this.view();
        return fitted.some((v) => isDeepStrictEqual(v, view));
      }, `the game follows the window to ${width}x${height}`)
      .toBe(true);
  }

  /** Waits for the web fonts and the panel's entrance animation, so that positions are final. */
  async settled(screen: string): Promise<void> {
    await this.page.evaluate(() => document.fonts.ready.then(() => undefined));
    await this.page
      .locator(`#screen-${screen} .panel`)
      .evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)).then(() => undefined));
  }

  /** What is wrong with a screen's layout: it scrolls, or something is cut off or covered. */
  layoutProblems(screen: string): Promise<string[]> {
    return this.$(`screen-${screen}`).evaluate((root) => {
      const problems: string[] = [];
      if (root.scrollHeight > root.clientHeight) problems.push(`scrolls down by ${root.scrollHeight - root.clientHeight}px`);
      if (root.scrollWidth > root.clientWidth) problems.push(`scrolls sideways by ${root.scrollWidth - root.clientWidth}px`);
      const buttons = [...root.querySelectorAll('button'), document.getElementById('btn-mute')!].filter((b) => b.getClientRects().length);
      for (const b of buttons) {
        const r = b.getBoundingClientRect();
        // Probe just inside the corners: whatever is on top there must be the button itself.
        for (const [x, y] of [[r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3], [r.right - 3, r.bottom - 3]]) {
          const hit = document.elementFromPoint(x!, y!);
          if (!hit || !b.contains(hit)) {
            problems.push(`${b.id || b.textContent} is cut off or covered`);
            break;
          }
        }
      }
      const corner = document.getElementById('btn-mute')!.getBoundingClientRect();
      for (const text of root.querySelectorAll('p, li, dd > *, .daily')) {
        const r = text.getBoundingClientRect();
        if (r.width && r.right > corner.left && r.left < corner.right && r.bottom > corner.top && r.top < corner.bottom) {
          problems.push(`"${text.textContent!.trim()}" is under the speaker button`);
        }
      }
      return problems;
    });
  }

  /** What is on the clipboard, pasted by keyboard: pages may not read it in every browser. */
  async paste(): Promise<string> {
    const box = await this.page.evaluateHandle(() => {
      const area = document.createElement('textarea');
      area.style.cssText = 'position: fixed; inset: 0 auto auto 0;';
      document.body.append(area);
      area.focus();
      return area;
    });
    await this.page.keyboard.press('ControlOrMeta+V');
    const text = await box.evaluate((area) => {
      area.remove();
      return area.value;
    });
    return text;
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
