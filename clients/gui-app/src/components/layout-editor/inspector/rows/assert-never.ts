/**
 * The closing case of a switch over a closed union.
 *
 * Both switches in this folder - the grammar row kind and the order group -
 * return `ReactNode`, which INCLUDES `undefined`, so falling off the end of
 * either is something TypeScript accepts in silence: a member added later
 * would silently render nothing without an exhaustive check.
 */
export function assertNever(value: never): never {
  throw new Error(`unhandled layout section member: ${JSON.stringify(value)}`);
}
