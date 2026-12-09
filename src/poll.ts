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
 */
export async function poll<T>(
  check: () => Promise<T>,
  isDone: (value: T) => boolean,
  options: { intervalMs: number; timeoutMs: number; what: string; signal?: AbortSignal | undefined },
): Promise<T> {
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    let value: T | typeof Retry;
    try {
      value = await check();
    } catch (error) {
      if (error !== Retry) throw error;
      value = Retry;
    }
    if (value !== Retry && isDone(value)) return value;
    if (Date.now() + options.intervalMs > deadline) {
      throw new PollTimeoutError(`${options.what} did not finish within ${Math.round(options.timeoutMs / 1000)} s`);
    }
    await sleep(options.intervalMs, options.signal);
  }
}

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
  const timer = setTimeout(() => {
    state.timedOut = true;
    controller.abort();
  }, ms);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  else signal?.addEventListener("abort", onAbort, { once: true });
  state.done = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  };
  return state;
}

/** Thrown inside a `poll` check to try again after the interval. */
export const Retry = Symbol("Retry");
