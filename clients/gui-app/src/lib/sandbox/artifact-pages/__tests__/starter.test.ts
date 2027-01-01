import { afterEach, describe, expect, it, vi } from "vitest";

/** Runs the starter's script where `register` rejects, and answers what it tells the app. */
async function startWhereRegisterRejects(error: Error): Promise<unknown> {
  const told = Promise.withResolvers<unknown>();
  vi.stubGlobal("__ARTIFACT_PAGES_APP_ORIGIN__", window.location.origin);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(window, "postMessage").mockImplementation((message: unknown) =>
    told.resolve(message),
  );
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      register: () => Promise.reject(error),
      addEventListener: () => undefined,
    },
  });
  vi.resetModules();
  await import("../starter");
  return told.promise;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "serviceWorker");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the starter page when the worker cannot be registered", () => {
  it.each([
    {
      // Chrome with third-party cookies blocked, as in its Incognito windows.
      where: "Chrome denies it",
      error: new DOMException(
        "The user denied permission to use Service Worker.",
        "NotSupportedError",
      ),
      reason: "unsupported",
    },
    {
      // Firefox with third-party cookies blocked.
      where: "Firefox denies it",
      error: new DOMException("The operation is insecure.", "SecurityError"),
      reason: "unsupported",
    },
    {
      where: "its script did not arrive",
      error: new TypeError("An unknown error occurred fetching the script."),
      reason: "failed",
    },
    {
      where: "the browser gave up on this try",
      error: new DOMException("The operation was aborted.", "AbortError"),
      reason: "failed",
    },
  ])("says $reason when $where", async ({ error, reason }) => {
    expect(await startWhereRegisterRejects(error)).toEqual({
      kind: "starter-failed",
      reason,
    });
    expect(console.warn).toHaveBeenCalledWith(expect.any(String), error);
  });
});
