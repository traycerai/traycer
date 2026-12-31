/** The renderer can date an in-process GET only when its caller is known.
 * Pass the tap down the synchronous call stack, never across IPC or an await. */
export type ReadTap = (
  event: "get" | "getReturn" | "runnerSend" | "runnerAnswer",
  result: "sent" | "answered" | "cancelled" | "failed",
) => void;
let current: ReadTap | undefined;

export function sandboxReadTap(): ReadTap | undefined {
  return current;
}

export function withSandboxReadTap<T>(
  tap: ReadTap | undefined,
  start: () => T,
): T {
  const previous = current;
  current = tap;
  try {
    return start();
  } finally {
    current = previous;
  }
}
