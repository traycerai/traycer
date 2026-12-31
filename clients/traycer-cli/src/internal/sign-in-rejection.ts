/**
 * A rejected refresh can leave the original host refusal intact.
 * Mark it separately so callers can distinguish a rejected sign-in
 * from a host authentication failure.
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
