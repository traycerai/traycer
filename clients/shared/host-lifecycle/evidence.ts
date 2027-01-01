// Every external boundary is total over three outcomes. Callers must never
// collapse `indeterminate` into a boolean that looks like "absent" or a
// concrete value — that is the failure mode the annexes enumerate in
// today's controllers (launchctl non-zero → not-loaded, schtasks error →
// not-installed, login-item throw → not-registered).

/**
 * Three-way evidence over a value. Parameterized by the platform's
 * indeterminate cause union so macOS / Windows / Linux keep distinct cause
 * sets (annex design — do not flatten into one shared union).
 */
export type Evidence<T, Cause extends string = string> =
  | { readonly kind: "observed"; readonly value: T }
  | { readonly kind: "absent" }
  | { readonly kind: "indeterminate"; readonly cause: Cause };

export function observed<T, Cause extends string>(
  value: T,
): Evidence<T, Cause> {
  return { kind: "observed", value };
}

export function absent<T, Cause extends string>(): Evidence<T, Cause> {
  return { kind: "absent" };
}

export function indeterminate<T, Cause extends string>(
  cause: Cause,
): Evidence<T, Cause> {
  return { kind: "indeterminate", cause };
}

/**
 * Compile-time exhaustiveness guard for `if`-chain narrowing.
 *
 * Call this at the end of an `if` chain. An unhandled union member cannot
 * narrow to `never`, so adding one fails compilation at the missing case.
 *
 * The throw is unreachable by construction; it exists so a value that slipped
 * past the type system at runtime (untyped JSON, a version skew across a
 * package boundary) is loud rather than silently mis-planned.
 */
export function assertNever(value: never, context: string): never {
  throw new Error(`${context}: unhandled union arm ${JSON.stringify(value)}`);
}

/**
 * Versioned durable on-disk record decode verdict.
 * Total over raw shapes — never throws a shape that a caller could read as
 * "absent". Each arm is a distinct planner input.
 */
export type DurableRecord<T> =
  | { readonly kind: "valid"; readonly value: T; readonly version: number }
  | { readonly kind: "absent" }
  | { readonly kind: "corrupt" }
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "unsupported-version"; readonly version: number };
