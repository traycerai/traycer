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
 * A later request of a person's write, not sent because the sign-in the write
 * began on has ended. An earlier request of the write went out.
 */
export class WriteSignInEndedError extends Error {
  constructor() {
    super("The sign-in ended before the write's next request was sent");
    this.name = "WriteSignInEndedError";
  }
}

/**
 * Writes once naming the computer. On `host_not_bound` it re-reads where the
 * computer is: still the written environment, it writes once more there; another
 * environment or none, it never sends the write elsewhere, since a record or key
 * belongs to the environment the person acted on, and the refusal is the answer.
 * A second refusal is the answer too. With no computer the write names none, as
 * an older client's does.
 *
 * `signInCurrent` says whether the sign-in the first write went on is still
 * the one sending. Neither the re-read nor the second write goes once it has
 * ended: both throw {@link WriteSignInEndedError}, checked with no await
 * before each is sent.
 */
export async function writeForExpectedHost<T>(
  { environmentId, expectedHost }: EnvironmentWriteTarget,
  write: (hostId: string | null) => Promise<T>,
  refused: (answer: T) => boolean,
  signInCurrent: () => boolean,
): Promise<T> {
  if (expectedHost === null) return write(null);
  const first = await write(expectedHost.hostId);
  if (!refused(first)) return first;
  if (!signInCurrent()) throw new WriteSignInEndedError();
  const current = await currentEnvironmentId(expectedHost);
  if (current !== environmentId) return first;
  if (!signInCurrent()) throw new WriteSignInEndedError();
  return write(expectedHost.hostId);
}
