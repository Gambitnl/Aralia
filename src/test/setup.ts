// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 27/02/2026, 09:30:10
 * Dependents: None (Orphan)
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import '@testing-library/jest-dom';
import { cleanup } from '@testing-library/react';
// GG-14: jsdom has no canvas backend, so getContext('2d') throws "Not implemented".
// vitest-canvas-mock stubs the 2d context with vi.fn() spies so canvas-painting
// components (minimaps, atlas strips, map tiles) can assert real draw calls.
import 'vitest-canvas-mock';

// jsdom has no Web Locks; playSession refuses saves without it. Stub a
// grant-everything lock manager so save/load paths reach mocked storage.
if (!('locks' in navigator)) {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (
        _name: string,
        optionsOrCallback: unknown,
        callback?: (lock: object) => Promise<unknown>,
      ) => {
        const cb = (typeof optionsOrCallback === 'function' ? optionsOrCallback : callback) as (
          lock: object,
        ) => Promise<unknown>;
        return cb({});
      },
    },
  });
}

// Polyfill ResizeObserver for React Measure/Three.js tests
global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// Runs a cleanup after each test case (e.g. clearing jsdom)
// afterEach is injected as a global by vitest (globals: true in config)
afterEach(() => {
    cleanup();
});
