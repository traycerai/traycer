/**
 * What a suite names of the fake image server without loading it: a suite that
 * resets modules loads the server itself after each reset, so it must not hold
 * the server's modules from an import of its own.
 */
export const FAKE_IMAGE_SRC = "images/shot.png";
export const FAKE_IMAGE_HASH = "b".repeat(64);

export interface FakeImageServerCall {
  readonly method: "prepare" | "commit" | "abort";
  readonly operationId: string | null;
  /** What a Prepare was sent: the bytes, or the address of a remote image. */
  readonly source?: "bytes" | "remote";
}

/** The calls of one method a server received. */
export function callsOf(
  server: { readonly calls: readonly FakeImageServerCall[] },
  method: FakeImageServerCall["method"],
): number {
  return server.calls.filter((call) => call.method === method).length;
}
