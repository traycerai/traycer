/** Callers explicitly limit total attempts, including the first sample. */
export const PRECONDITION_SAMPLE_ATTEMPTS = 3;

/**
 * Retry only Windows test setup reads, never the sample being asserted.
 * Cold PowerShell startup can exhaust the sampler timeout on busy CI.
 * Each attempt has its own timeout, so retry null immediately and let
 * exceptions propagate.
 */
export async function samplePrecondition<T>(
  precondition: string,
  attempts: number,
  sample: () => Promise<T | null>,
): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const result = await sample();
    if (result !== null) return result;
  }
  throw new Error(
    `precondition "${precondition}" returned no result after ${String(attempts)} attempts`,
  );
}
