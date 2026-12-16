import { mock } from "node:test";

import { DEFAULT_CONNECTION_TIMEOUT_IN_MS } from "../../base";

type Callback = (...args: unknown[]) => void;

/**
 * Runs the waits between retries on the next tick, so tests of token requests (which retry 3 times on their own)
 * don't wait. Request timeouts keep real timers. Restore it with `mock.restoreAll()` or the returned mock.
 */
export function skipRetryWaits() {
  return runTimersNow((ms) => ms === undefined || ms < DEFAULT_CONNECTION_TIMEOUT_IN_MS);
}

/**
 * Makes request timeouts of `ms` (the SDK's default) expire on the next tick, as if the server never answered. Other
 * timers are real. Restore it with `mock.restoreAll()` or the returned mock.
 */
export function expireRequestTimeouts(ms: number = DEFAULT_CONNECTION_TIMEOUT_IN_MS) {
  return runTimersNow((delay) => delay === ms);
}

function runTimersNow(now: (ms: number | undefined) => boolean) {
  const realSetTimeout = global.setTimeout;
  return mock.method(global, "setTimeout", ((callback: Callback, ms?: number, ...args: unknown[]) => {
    // Still asynchronous, and a real timer that clearTimeout can cancel, like the timer it replaces.
    return realSetTimeout(callback, now(ms) ? 0 : ms, ...args);
  }) as typeof setTimeout);
}
