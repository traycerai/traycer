/**
 * The messenger attempts one refresh and retry on UNAUTHORIZED. A rejected
 * refresh rethrows the original host refusal without the refresh verdict.
 * The revalidator’s caller marks it separately so callers can distinguish
 * a dead sign-in from a host authentication failure.
 */
const refusalsAfterRejectedSignIn = new WeakSet<object>();

export function markRefusalAfterRejectedSignIn(refusal: object): void {
  refusalsAfterRejectedSignIn.add(refusal);
}

export function isRefusalAfterRejectedSignIn(refusal: unknown): boolean {
  return (
    typeof refusal === "object" &&
    refusal !== null &&
    refusalsAfterRejectedSignIn.has(refusal)
  );
}
