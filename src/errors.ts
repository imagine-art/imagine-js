import type { ValidationIssue } from "./types.js";

/** Base class for every error the SDK throws. */
export class ImagineError extends Error {
  /** HTTP status, when the error came from an API response. */
  readonly status: number | undefined;
  /** ImagineArt error code from the response body, such as 1210 for a key over its credit limit. */
  readonly code: number | undefined;
  /** The parsed response body, when there was one. */
  readonly body: unknown;

  constructor(
    message: string,
    options: { status?: number | undefined; code?: number | undefined; body?: unknown; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.status = options.status;
    this.code = options.code;
    this.body = options.body;
  }
}

/** 401: the API key is missing, invalid, revoked or expired. */
export class AuthenticationError extends ImagineError {}

/** An opt-in generation check failed before the SDK sent the job. */
export class InputValidationError extends ImagineError {
  constructor(readonly issues: ValidationIssue[]) {
    super(`Invalid generation inputs: ${issues.map((issue) => issue.message).join(" ")}`);
  }
}

/** 402: the organization is out of credits, or the key reached its credit limit (code 1210). */
export class InsufficientCreditsError extends ImagineError {}

/** 429: rate limit reached. `retryAfterMs` comes from the Retry-After header. */
export class RateLimitError extends ImagineError {
  readonly retryAfterMs: number | undefined;

  constructor(message: string, options: ConstructorParameters<typeof ImagineError>[1] & { retryAfterMs?: number | undefined }) {
    super(message, options);
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** 5xx: a server or upstream failure. */
export class InternalServerError extends ImagineError {}

/** The request never got a response: a network failure or the request timeout. */
export class ConnectionError extends ImagineError {}

/** A generation or App run ended in a failed state. The final status is in `result`. */
export class GenerationFailedError extends ImagineError {
  readonly result: unknown;

  constructor(message: string, result: unknown) {
    super(message, { body: result });
    this.result = result;
  }
}

/** Polling gave up before the job finished. The job may still finish later. */
export class PollTimeoutError extends ImagineError {}
