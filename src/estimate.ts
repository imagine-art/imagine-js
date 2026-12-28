import { ImagineError } from "./errors.js";
import type { GenerateParams } from "./types.js";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

// Only interpret products of published multipliers. Never evaluate a server-supplied expression.
export function estimate(price: unknown, { model, input }: GenerateParams): number {
  const unavailable = (reason: string) => new ImagineError(`Cannot estimate credits for ${model}: ${reason}`);
  if (!record(price) || !positive(price.base)) throw unavailable("missing or invalid base price");
  let credits = price.base;
  if (price.formula === undefined && price.factors === undefined) return credits;
  if (typeof price.formula !== "string" || !record(price.factors)) throw unavailable("incomplete price");

  const [base, ...names] = price.formula.split("*").map(part => part.trim());
  const factors = price.factors;
  if (base !== "base" || names.length !== Object.keys(factors).length || new Set(names).size !== names.length) {
    throw unavailable("unsupported pricing formula");
  }
  for (const name of names) {
    const factor = factors[name];
    if (!Object.hasOwn(factors, name) || !record(factor)) throw unavailable("unsupported pricing formula");
    const value = input[name] === undefined ? factor.default : input[name];
    let multiplier: unknown;
    if (record(factor.values) && (typeof value === "string" || typeof value === "number")) {
      multiplier = factor.values[String(value)];
    } else if (name === "duration" && factor.values === undefined) {
      multiplier = value;
    }
    if (!positive(multiplier)) throw unavailable(`no usable multiplier for ${name}`);
    credits *= multiplier;
  }
  if (!positive(credits)) throw unavailable("invalid total");
  return credits;
}
