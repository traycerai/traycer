import { runInNewContext } from "node:vm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  BUNDLED_BUILD_META_NAME,
  bundledBuildIdFromHtml,
  bundledBuildReloadClient,
  resolveBundledDevelopment,
} from "../../gui-app/vite/bundled-build-reload";

/** Runs the served script, on a fake clock, against this `fetch`. */
function runReloadClient(
  answer: (
    path: string,
    init: { readonly signal: AbortSignal },
  ) => Promise<Response>,
) {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const fetch = vi.fn(answer);
  const reload = vi.fn();
  runInNewContext(bundledBuildReloadClient("build-one", "/build-revision"), {
    fetch,
    location: { reload },
    setTimeout,
    clearTimeout,
    AbortController,
    console: { warn: vi.fn() },
  });
  return { fetch, reload };
}

describe("bundled build reload", () => {
  it("allows bundled mode only for development builds", () => {
    expect(resolveBundledDevelopment("dev", undefined)).toBe(false);
    expect(resolveBundledDevelopment("dev", "vite")).toBe(false);
    expect(resolveBundledDevelopment("dev", "bundled")).toBe(true);
    expect(() => resolveBundledDevelopment("staging", "bundled")).toThrow(
      "requires TRAYCER_WEB_ENV=dev",
    );
    expect(() => resolveBundledDevelopment("production", "bundled")).toThrow(
      "requires TRAYCER_WEB_ENV=dev",
    );
    expect(() => resolveBundledDevelopment("dev", "invalid")).toThrow(
      "must be vite or bundled",
    );
  });

  it("checks one build at a time, and reloads only for a different one", async () => {
    const answers: PromiseWithResolvers<Response>[] = [];
    const { fetch, reload } = runReloadClient(() => {
      const answer = Promise.withResolvers<Response>();
      answers.push(answer);
      return answer.promise;
    });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      "/build-revision",
      expect.objectContaining({ cache: "no-store" }),
    );
    answers[0].resolve(new Response("build-one"));
    await vi.advanceTimersByTimeAsync(750);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();

    answers[1].resolve(new Response("build-two"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("aborts a stalled build check and polls again", async () => {
    const { fetch, reload } = runReloadClient(
      (_path, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );

    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch.mock.calls[0]?.[1].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(750);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it("reads the build ID from the served HTML marker", () => {
    expect(
      bundledBuildIdFromHtml(
        `<meta content="build-two" name="${BUNDLED_BUILD_META_NAME}">`,
      ),
    ).toBe("build-two");
  });

  it("rejects a missing or empty build marker", () => {
    expect(bundledBuildIdFromHtml("<html></html>")).toBeNull();
    expect(
      bundledBuildIdFromHtml(
        `<meta name="${BUNDLED_BUILD_META_NAME}" content="">`,
      ),
    ).toBeNull();
  });
});
