/**
 * Safari/iOS before 16 lacks AbortSignal.timeout, below the phone's
 * WebView floor (clients/mobile/platform-floor.json). An unsupported
 * call would surface as a network error during sign-in or host listing.
 * Match the native TimeoutError DOMException for abortCauseOf and
 * describeFetchFailure. Unref the timer so Node can exit before it fires.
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
