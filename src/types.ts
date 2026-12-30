export interface ImagineOptions {
  /** API key. Defaults to the IMAGINE_API_KEY environment variable. */
  apiKey?: string | undefined;
  /**
   * Defaults to the IMAGINE_BASE_URL environment variable, then https://api.imagine.art/v1.
   * Must use https://, because every request sends the API key to this origin;
   * http:// is allowed only for localhost during development.
   */
  baseURL?: string | undefined;
  /** Your app's name, sent as the X-Imagine-App header on every request. */
  appName?: string | undefined;
  /** Timeout for each HTTP request, in milliseconds. Defaults to 60 000. */
  timeoutMs?: number | undefined;
  /** How many times to retry a request after a 429, or after a 5xx or network error on a read. Defaults to 2. */
  maxRetries?: number | undefined;
}

export interface RequestOptions {
  /** Cancels the request, or the polling, when aborted. */
  signal?: AbortSignal | undefined;
}

export interface PollOptions extends RequestOptions {
  /** Time between status checks, in milliseconds. */
  pollIntervalMs?: number | undefined;
  /** Stop polling after this long, in milliseconds. Defaults to 10 minutes. */
  timeoutMs?: number | undefined;
}

export interface WaitOptions extends PollOptions {
  /** Wait until the job finishes (default), or return as soon as it is submitted. */
  wait?: boolean | undefined;
}

export interface Pagination {
  limit: number;
  has_more: boolean;
  next_cursor: string | null;
}

/** One page of a list endpoint. Pass `pagination.next_cursor` as `cursor` to get the next page. */
export interface Page<T> {
  data: T[];
  pagination: Pagination | undefined;
}

export interface ListParams {
  limit?: number | undefined;
  cursor?: string | undefined;
}

// Generations

export type GenerationStatus = "pending" | "processing" | "completed" | "failed";

export interface MediaOutput {
  url: string;
  [key: string]: unknown;
}

export interface Generation {
  id: string;
  status: GenerationStatus;
  /** The status as a number: 0 pending, 1 processing, 2 completed. */
  status_code?: number;
  /** The inputs the generation was made with. */
  input?: Record<string, unknown>;
  /** Image outputs. Signed URLs, valid for 166 hours: download what you want to keep. */
  images?: MediaOutput[];
  /** Video outputs. Signed URLs, valid for 166 hours. */
  videos?: MediaOutput[];
  /** In `generations.list()` results: the model, output type, credits charged and creation time. */
  model?: string;
  type?: "image" | "video" | string;
  credits?: number;
  created_at?: string;
  [key: string]: unknown;
}

export interface GenerateParams {
  /** A model ID from `imagine.models.list()`, such as "imagineart-2.0". */
  model: string;
  /** The model's inputs, such as `{ prompt, aspect_ratio }`. Only inputs the model lists are accepted. */
  input: Record<string, unknown>;
}

export interface ValidationOptions extends RequestOptions {
  /** Use a model from models.list() or models.listAll() without fetching the catalog again. */
  model?: Model | undefined;
}

export interface GenerateOptions extends WaitOptions {
  /** Check inputs before submitting. Pass a model to check locally, or true to look it up. */
  validate?: boolean | Model | undefined;
}

export type ValidationCode =
  | "unknown_model" | "model_mismatch" | "wrong_model_type" | "invalid_input"
  | "unknown_field" | "required" | "type" | "choice" | "min" | "max" | "min_length" | "max_length";

export interface ValidationIssue {
  /** The input name, or null for an issue with the model or input object as a whole. */
  field: string | null;
  code: ValidationCode;
  message: string;
}

export type ValidationResult =
  | { valid: true; issues: [] }
  | { valid: false; issues: ValidationIssue[] };

export interface ListGenerationsParams extends ListParams {
  model?: string | undefined;
  status?: GenerationStatus | undefined;
}

// Files

export type FileStatus = "pending" | "finished" | "error";

export interface UploadedFile {
  id: string;
  /** Public URL to pass to any URL input, such as `image_url`. Works once `status` is "finished". */
  url: string;
  status: FileStatus;
  type?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface UploadOptions extends RequestOptions {
  /** MIME type, such as "image/png". Guessed from a Blob's type or a file path's extension when left out. */
  contentType?: string | undefined;
  /** Wait until the file is processed and its URL works (default). */
  wait?: boolean | undefined;
  /** Stop waiting for processing after this long, in milliseconds. Defaults to 2 minutes. */
  timeoutMs?: number | undefined;
}

export interface FileSummary {
  id: string;
  type: string;
  created_at: string;
  [key: string]: unknown;
}

// Apps

export interface AppInput {
  id: string;
  handle: string;
  node_id: string;
  node_type: string;
  name?: string;
  description?: string;
  [key: string]: unknown;
}

export interface App {
  id: string;
  name: string;
  slug?: string;
  description?: string;
  visibility?: string;
  /** Creator fee tier: none (0), low (10), medium (20) or high (30) credits on top of `base_cost`. */
  monetization?: "none" | "low" | "medium" | "high" | string;
  base_cost?: number;
  /** The inputs a run takes. `apps.list()` returns this empty; `apps.get()` fills it in. */
  inputs: AppInput[];
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface AppRunInput extends AppInput {
  value: unknown;
}

export interface ListAppsParams extends ListParams {
  /** "mine" lists only your organization's Apps. */
  scope?: "mine" | undefined;
}

export interface RunAppOptions extends WaitOptions {
  /** How many times to run the App; each execution is one run in the result. Defaults to 1. */
  executionCount?: number | undefined;
}

export type AppRunStatus = "pending" | "processing" | "completed" | "failed";

/** One finished output of an App run, under `output.content[output.type]`. */
export interface AppOutputContent {
  id: string;
  /** The output's URL. */
  content: string;
  /** The same output at other sizes: `generation` (full size), `variation` (resized) and `thumbnail`. */
  urls?: { generation?: string[]; variation?: string[]; thumbnail?: string[] };
  format?: string;
  status?: string;
  node_id?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AppOutput {
  id: string;
  /** "image", "video", ... and the key of the finished output in `content`. */
  type: string;
  status: AppRunStatus;
  /** Null until the output is ready, then `{ [type]: AppOutputContent }`. */
  content: Record<string, AppOutputContent> | null;
}

export interface AppRun {
  task_id: string;
  status: AppRunStatus;
  outputs: AppOutput[];
  metadata: unknown;
  created_at: string;
  updated_at: string;
  /** Every finished output's URL, in order. Added by the SDK. */
  urls: string[];
}

// Models and prices

export interface ModelInput {
  name: string;
  kind: string;
  required?: boolean;
  values?: string[];
  min?: number;
  max?: number;
  min_length?: number;
  max_length?: number;
  [key: string]: unknown;
}

export interface Model {
  id: string;
  type: "image" | "video" | string;
  inputs: ModelInput[];
  outputs: { name: string; kind: string }[];
  [key: string]: unknown;
}

export type Costs = Record<string, Record<string, unknown>>;
