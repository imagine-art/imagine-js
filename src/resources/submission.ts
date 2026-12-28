import { ImagineError } from "../errors.js";

/** Checks only fields needed to use an accepted submission; HTTP envelopes are checked by the client. */
export function requireSubmissionId(data: unknown, field: string, resource: string, rawAssetPath = false): string {
  const value = isObject(data) ? data[field] : undefined;
  const invalid = () => new ImagineError(`Invalid ${resource} submission response: \`${field}\` must be a usable, non-empty string.`);
  if (typeof value !== "string" || value.trim().length === 0 || value === "." || value === "..") {
    throw invalid();
  }
  try {
    encodeURIComponent(value);
  } catch {
    throw invalid(); // A lone surrogate cannot be encoded for a status endpoint.
  }
  // Upload IDs are also appended unescaped to the public asset URL. These characters would
  // change its path or query instead of naming the asset returned by the API.
  if (rawAssetPath && /[/?#%\\\u0000-\u001f\u007f]/.test(value)) throw invalid();
  return value;
}

/** Keeps a signed URL byte-for-byte; only its suitability for a storage PUT is checked. */
export function requireUploadUrl(data: unknown): string {
  const value = isObject(data) ? data.upload_url : undefined;
  if (typeof value === "string" && /^https?:\/\//i.test(value) && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)) {
    try {
      const url = new URL(value);
      // In HTTP(S) URLs a raw backslash before the query acts as a path separator.
      // A signed query value can contain one, so inspect only the authority and path.
      const beforeQuery = value.split(/[?#]/, 1)[0] ?? "";
      if ((url.protocol === "https:" || url.protocol === "http:") && url.hostname && !url.username && !url.password && !beforeQuery.includes("\\")) {
        return value;
      }
    } catch {
      // Report the field, never the signed URL or its query parameters.
    }
  }
  throw new ImagineError("Invalid file upload initialization response: `upload_url` must be an absolute HTTP(S) URL without embedded credentials.");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
