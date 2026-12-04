/** Input policy tests; browser clicks supply the separate real isTrusted proof. */
import { afterEach, describe, expect, it } from 'vitest';
import { isGenuinePlayInput, type PlayInput } from '../playActivity';
afterEach(() => { document.body.innerHTML = ''; });
function sample(markup: string, overrides: Partial<PlayInput> = {}): PlayInput {
  document.body.innerHTML = markup;
  return { type: 'click', isTrusted: true, target: document.querySelector('[data-target]') ?? document.body, ...overrides };
}

describe('Chronicle genuine-play input boundary', () => {
  it.each(['save_game', 'go_to_main_menu', 'toggle_auto_save', 'TOGGLE_LOGBOOK', 'OPEN_MERCHANT', 'cycle_rules_edition'])(
    'does not count management/inspection action %s', action => {
      expect(isGenuinePlayInput(sample(`<button data-target data-action-type="${action}">Inspect</button>`))).toBe(false);
    },
  );
  it.each(['move', 'talk', 'take_item', 'BUY_ITEM', 'SELL_ITEM', 'TAKE_SHORT_REST', 'TOGGLE_ITEM_JUNK'])(
    'counts trusted gameplay action %s', action => {
      expect(isGenuinePlayInput(sample(`<button data-target data-action-type="${action}">Act</button>`))).toBe(true);
    },
  );
  it.each(['window-save-slot-window', 'window-load-game-window', 'dev-menu', 'aralia-perf-hud-root'])(
    'keeps %s inspection and backup clicks out of play dates', id => {
      expect(isGenuinePlayInput(sample(`<div id="${id}"><button data-target>Download copy</button></div>`))).toBe(false);
    },
  );
  it('excludes the system-menu trigger and portalled menu items', () => {
    expect(isGenuinePlayInput(sample('<div id="system-menu"><button data-target>Menu</button></div>'))).toBe(false);
    expect(isGenuinePlayInput(sample('<div role="menu"><button role="menuitem" data-action-type="save_game" data-target>Save Game</button></div>'))).toBe(false);
  });
  it('counts real actions in gameplay menus while excluding keyboard menu navigation', () => {
    expect(isGenuinePlayInput(sample('<div role="menu"><button role="menuitem" data-action-type="BUY_ITEM" data-target>Buy</button></div>'))).toBe(true);
    expect(isGenuinePlayInput(sample('<div role="menu"><button role="menuitem" data-target>Inspect</button></div>', { type: 'keydown', code: 'ArrowDown' }))).toBe(false);
  });
  it('distinguishes scene input, keyboard movement and management shortcuts', () => {
    expect(isGenuinePlayInput(sample('<canvas data-target></canvas>', { type: 'pointerdown' }))).toBe(true);
    expect(isGenuinePlayInput(sample('<div data-target></div>', { type: 'keydown', code: 'KeyW' }))).toBe(true);
    expect(isGenuinePlayInput(sample('<div data-target></div>', { type: 'keydown', code: 'KeyS', ctrlKey: true }))).toBe(false);
    expect(isGenuinePlayInput(sample('<input data-target/>', { type: 'keydown', code: 'KeyW' }))).toBe(false);
    expect(isGenuinePlayInput(sample('<div data-target></div>', { type: 'keydown', code: 'Escape' }))).toBe(false);
    expect(isGenuinePlayInput(sample('<button data-target>Act</button>', { isTrusted: false }))).toBe(false);
  });
});
