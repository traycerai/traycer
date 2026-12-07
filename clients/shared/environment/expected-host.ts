// A person's write that holds only while the computer they acted from is still
// in the environment it names. Nothing here logs.

/** Equals `EXPECTED_HOST_ID_HEADER` in the internal repository. */
export const EXPECTED_HOST_ID_HEADER = "x-traycer-expected-host-id";

/** The computer the person acted from, and how to read the environment it is in now. */
export interface ExpectedHost {
  readonly hostId: string;
  /** Null when the computer is in no environment. */
  readonly readEnvironmentId: () => Promise<string | null>;
}

/** The environment a person's write addresses, and the computer whose placement named it, if one did. */
export interface EnvironmentWriteTarget {
  readonly environmentId: string;
  readonly expectedHost: ExpectedHost | null;
}

export function expectedHostHeaders(
  hostId: string | null,
): Record<string, string> {
  return hostId === null ? {} : { [EXPECTED_HOST_ID_HEADER]: hostId };
}

/** Authn's refusal of a write whose computer has left the addressed environment. */
export function isHostNotBound(status: number, body: unknown): boolean {
  return (
    status === 409 &&
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    body.code === "host_not_bound"
  );
}

async function currentEnvironmentId(
  expectedHost: ExpectedHost,
): Promise<string | null> {
  try {
    return await expectedHost.readEnvironmentId();
  } catch {
    return null;
  }
}

/**
 * Writes once naming the computer. On `host_not_bound` it re-reads where the
 * computer is: still the written environment, it writes once more there; another
 * environment or none, it never sends the write elsewhere, since a record or key
 * belongs to the environment the person acted on, and the refusal is the answer.
 * A second refusal is the answer too. With no computer the write names none, as
 * an older client's does.
 */
export async function writeForExpectedHost<T>(
  environmentId: string,
  expectedHost: ExpectedHost | null,
  write: (hostId: string | null) => Promise<T>,
  refused: (answer: T) => boolean,
): Promise<T> {
  if (expectedHost === null) return write(null);
  const first = await write(expectedHost.hostId);
  if (!refused(first)) return first;
  const current = await currentEnvironmentId(expectedHost);
  if (current !== environmentId) return first;
  return write(expectedHost.hostId);
}
