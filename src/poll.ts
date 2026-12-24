import { PollTimeoutError } from "./errors.js";

/** Resolves after `ms`, or rejects with the signal's reason when it aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Calls `check` until `isDone` returns true, sleeping `intervalMs` between calls.
 * `check` may throw `Retry` to be called again after the interval (for statuses that briefly error).
 * It must pass the signal it is given to its request: the signal aborts at the deadline, so a status
 * check that stalls or waits to be retried cannot outlast `timeoutMs`.
 */
export async function poll<T>(
  check: (signal: AbortSignal) => Promise<T>,
  isDone: (value: T) => boolean,
  options: { intervalMs: number; timeoutMs: number; what: string; signal?: AbortSignal | undefined },
): Promise<T> {
  const timedOut = () =>
    new PollTimeoutError(`${options.what} did not finish within ${Math.round(options.timeoutMs / 1000)} s`);
  const deadline = Date.now() + options.timeoutMs;
  const limit = linkSignal(options.timeoutMs, options.signal);
  try {
    for (;;) {
      let value: T | typeof Retry;
      try {
        value = await check(limit.signal);
      } catch (error) {
        if (limit.timedOut && error === limit.signal.reason) throw timedOut();
        if (error !== Retry) throw error;
        value = Retry;
      }
      if (value !== Retry && isDone(value)) return value;
      if (Date.now() + options.intervalMs > deadline) throw timedOut();
      await sleep(options.intervalMs, options.signal);
    }
  } finally {
    limit.done();
  }
}

const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * An AbortSignal that fires on the caller's signal or after `ms`. Call `done()` once the work ends.
 * (AbortSignal.any and AbortSignal.timeout together would need Node 20.)
 */
export interface LinkedSignal {
  signal: AbortSignal;
  timedOut: boolean;
  done: () => void;
}

export function linkSignal(ms: number, signal: AbortSignal | undefined): LinkedSignal {
  const controller = new AbortController();
  const state: LinkedSignal = { signal: controller.signal, timedOut: false, done: () => {} };
  // setTimeout cannot count past 2^31 - 1 ms (about 24.8 days). Given Infinity or anything larger it
  // fires after 1 ms instead, so a caller who asked for "no timeout" would see every request fail at
  // once. Infinity means no timer; a finite value above the limit is capped to it.
  const timer =
    ms === Infinity
      ? undefined
      : setTimeout(() => {
          state.timedOut = true;
          controller.abort();
        }, Math.min(ms, MAX_TIMER_MS));
  const unfollow = follow(signal, controller);
  state.done = () => {
    clearTimeout(timer);
    unfollow();
  };
  return state;
}

/**
 * Makes our own controller stop whenever the caller's signal stops, with the same reason.
 * If the caller's signal has already stopped, our controller stops right away.
 * It returns a cleanup function. Call it when the work is finished so the caller's signal
 * does not keep a listener for every request it was ever used with.
 */
export function follow(signal: AbortSignal | undefined, controller: AbortController): () => void {
  if (!signal) return noop;
  if (signal.aborted) {
    controller.abort(signal.reason);
    return noop;
  }
  // Pass the stop on to our controller, keeping the reason the caller gave
  const onAbort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

const noop = () => {};

/** Thrown inside a `poll` check to try again after the interval. */
export const Retry = Symbol("Retry");
