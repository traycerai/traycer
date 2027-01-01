/**
 * Host activity probes need a timeout even where AbortSignal.timeout is
 * missing. Abort with the native TimeoutError shape and unref the timer
 * where supported so it cannot keep Node running.
 */
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(
      new DOMException("The operation timed out.", "TimeoutError"),
    );
  }, ms);
  if (typeof timer === "object" && "unref" in timer) {
    timer.unref();
  }
  return controller.signal;
}
