import { isDeepStrictEqual } from "node:util";

/**
 * Run a script against independent readers at the same observations.
 * Return all externally visible values, effects and stamps to compare.
 * Throw for unexpected fixture failures, return expected refusals as data.
 * Never print wire rows, identities, cursor values or request bodies.
 */
export async function assertListReadEquivalence<Case, Result>(
  cases: readonly Case[],
  ordinary: (item: Case) => Promise<Result>,
  optimized: (item: Case) => Promise<Result>,
): Promise<void> {
  if (cases.length === 0) throw new Error("Missing list observations");
  for (const [index, item] of cases.entries()) {
    const expected = await ordinary(item);
    const actual = await optimized(item);
    if (!isDeepStrictEqual(actual, expected)) {
      throw new Error(
        `List observation ${index + 1} differs from its ordinary read`,
      );
    }
  }
}
