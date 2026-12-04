/** Browser-lock stand-in for disposable storage tests; real tabs are checked separately. */
export function installBrowserLocksFixture(): void {
  const held = new Map<string, { mode: string; count: number }>();
  const pending: (() => void)[] = [];
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    async query() { return { held: [...held].flatMap(([name, lock]) => Array.from({ length: lock.count }, () => ({ name, mode: lock.mode }))), pending: [] }; },
    request(name: string, options: unknown, callback?: (lock: unknown) => unknown) {
      const config = typeof options === 'function' ? {} : options as { mode?: string; ifAvailable?: boolean };
      const work = (typeof options === 'function' ? options : callback) as (lock: unknown) => unknown;
      return new Promise((resolve, reject) => {
        const attempt = () => {
          const current = held.get(name), mode = config.mode ?? 'exclusive';
          if (current && !(current.mode === 'shared' && mode === 'shared')) {
            if (config.ifAvailable) { Promise.resolve(work(null)).then(resolve, reject); return; }
            pending.push(attempt); return;
          }
          held.set(name, { mode, count: (current?.count ?? 0) + 1 });
          const release = () => {
            const lock = held.get(name)!;
            if (--lock.count === 0) held.delete(name);
            for (const retry of pending.splice(0)) retry();
          };
          Promise.resolve(work({ name, mode })).then(value => { release(); resolve(value); }, error => { release(); reject(error); });
        };
        attempt();
      });
    },
  } });
}
