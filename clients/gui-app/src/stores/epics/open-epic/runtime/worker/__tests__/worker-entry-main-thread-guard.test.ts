/**
 * The entry's documented promise, against a real window.
 *
 * `bridge-transports-scope-guard.test.ts` in `clients/shared` pins the guard
 * FUNCTION against shaped doubles. This pins the PROMISE: importing the actual
 * entry module on a thread that has a `document` fails, and fails with an
 * error a developer can act on.
 *
 * A Window also supports postMessage and adding and removing listeners, so
 * checking those methods alone can start the runtime on the page. jsdom's
 * ambient global gives us that window shape, including a document, without
 * relying on a test double.
 */
import { describe, expect, it } from "vitest";

import { resolveWorkerScopeTransport } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";

describe("the runtime worker entry on the main thread", () => {
  it("runs in a scope that satisfies the message-target shape", () => {
    // The premise of everything below: this really is the shape the old guard
    // accepted. Without this the two tests that follow could be passing
    // because jsdom's global is missing something unrelated.
    expect(typeof Reflect.get(globalThis, "postMessage")).toBe("function");
    expect(typeof Reflect.get(globalThis, "addEventListener")).toBe("function");
    expect(typeof Reflect.get(globalThis, "removeEventListener")).toBe(
      "function",
    );
    expect(Reflect.get(globalThis, "document")).toBeDefined();
  });

  it("throws from the guard when handed the real ambient global", () => {
    expect(() => resolveWorkerScopeTransport(globalThis)).toThrow(
      /epic-runtime-worker-entry was loaded on the main thread/,
    );
  });

  it("fails the import of the real entry module", async () => {
    // The module body runs on import. Load its dependencies first so the
    // listener spy below sees only what the body itself adds: the guard throws
    // before `listenForErrorReportOptIn`, and that call is what would listen
    // for `message`.
    await import("../worker-error-reports");
    await import("../epic-runtime-worker-host");
    await import("../install-epic-runtime-core");
    const added: string[] = [];
    const original = globalThis.addEventListener.bind(globalThis);
    globalThis.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options: boolean | AddEventListenerOptions | undefined,
    ) => {
      added.push(type);
      original(type, listener, options);
    };
    try {
      await expect(import("../epic-runtime-worker-entry")).rejects.toThrow(
        /epic-runtime-worker-entry was loaded on the main thread/,
      );
      expect(added).not.toContain("message");
    } finally {
      globalThis.addEventListener = original;
    }
  });
});
