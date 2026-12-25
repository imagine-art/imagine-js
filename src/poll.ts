import { ConnectionError, InternalServerError, PollTimeoutError, RateLimitError } from "./errors.js";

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

/** Time kept back for the last status check, so its answer can arrive before the deadline. */
const LAST_CHECK_MS = 1000;

/**
 * Calls `check` until `isDone` returns true, sleeping `intervalMs` between calls.
 * A check that fails for a reason that may pass (see `isTemporary`) is made again after the interval: the
 * job goes on whether or not we can see it. This is only for a job known to exist, because it was just
 * `submitted` or an earlier check found it. Otherwise the error is thrown, so that waiting with, say, a
 * wrong base URL doesn't take until `timeoutMs` to fail.
 * It must pass the signal it is given to its request: the signal aborts at the deadline, so a status
 * check that stalls or waits to be retried cannot outlast `timeoutMs`.
 * For the same reason the last sleep is cut short: the last check starts `LAST_CHECK_MS` before the
 * deadline (or `intervalMs`, if that is shorter), because one started at the deadline would be aborted.
 */
export async function poll<T>(
  check: (signal: AbortSignal) => Promise<T>,
  isDone: (value: T) => boolean,
  options: { intervalMs: number; timeoutMs: number; what: string; submitted: boolean; signal?: AbortSignal | undefined },
): Promise<T> {
  let exists = options.submitted;
  /** Why the latest check failed, or undefined if it got an answer. */
  let failure: unknown;
  const timedOut = () =>
    new PollTimeoutError(`${options.what} did not finish within ${Math.round(options.timeoutMs / 1000)} s`, { cause: failure });
  const deadline = Date.now() + options.timeoutMs;
  const lastCheckMs = Math.min(LAST_CHECK_MS, options.intervalMs);
  const limit = linkSignal(options.timeoutMs, options.signal);
  // Remembered rather than read off the clock again: a timer can fire 1 ms early, which would look like
  // time for one more check.
  let isLastCheck = options.timeoutMs <= lastCheckMs;
  try {
    for (;;) {
      try {
        const value = await check(limit.signal);
        if (isDone(value)) return value;
        exists = true;
        failure = undefined;
      } catch (error) {
        if (limit.timedOut && error === limit.signal.reason) throw timedOut();
        if (!exists || !isTemporary(error)) throw error;
        failure = error;
      }
      if (isLastCheck) throw timedOut();
      // Already past 0 when this check was slow to answer: the last one then starts straight away.
      const untilLastCheck = Math.max(0, deadline - lastCheckMs - Date.now());
      isLastCheck = untilLastCheck <= options.intervalMs;
      await sleep(Math.min(options.intervalMs, untilLastCheck), options.signal);
    }
  } finally {
    limit.done();
  }
}

/** Failures that say nothing about the job itself: a rate limit, a server error, or no response. */
function isTemporary(error: unknown): boolean {
  return error instanceof RateLimitError || error instanceof InternalServerError || error instanceof ConnectionError;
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
