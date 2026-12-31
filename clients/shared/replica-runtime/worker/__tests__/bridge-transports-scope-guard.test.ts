/**
 * The guard's promise is that importing the runtime worker entry on the main
 * thread fails loudly. It did not hold: the check was the message-target shape
 * alone, and every `Window` satisfies that, so the accident it exists to catch
 * produced a runtime posting into the page and answering nothing - which is
 * how a worker that "boots" and never sends `ready` looks from the outside.
 *
 * The two scopes below are shaped from measurements, not from the spec. What
 * was measured, in Chromium (the desktop renderer) and in the two test scopes:
 *
 * | member               | Window | DedicatedWorkerGlobalScope | jsdom window | shim `self` |
 * | -------------------- | ------ | -------------------------- | ------------ | ----------- |
 * | `document`           | yes    | no                         | yes          | yes         |
 * | `importScripts`      | no     | yes                        | no           | no          |
 * | `postMessage.length` | 1      | 1                          | 2            | 0           |
 *
 * The last row is why this file exists in this shape. `postMessage.length`
 * looks like the discriminator - it is the one member that separates the two
 * TEST scopes - and it is 1 on both REAL scopes. A guard built on it passes
 * under jsdom and is inert in a browser.
 *
 * The GUI suite checks the real entry against a jsdom window.
 */
import { describe, expect, it, vi } from "vitest";

import { resolveWorkerScopeTransport } from "../bridge-transports";

function createWorkerScopeDouble(): object {
  return {
    postMessage: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    // Present but throwing is what a MODULE worker's scope really does; the
    // guard reads its type and never calls it.
    importScripts: (): never => {
      throw new TypeError("importScripts is not available in module workers");
    },
  };
}

/**
 * A window as this guard sees one. `document` is the marker; the three
 * message-target members are the ones that used to be the whole check, so a
 * double without them would pass for the wrong reason.
 */
function createWindowDouble(): object {
  return {
    postMessage: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    document: { title: "" },
  };
}

describe("resolveWorkerScopeTransport", () => {
  it("resolves a dedicated worker scope", () => {
    const scope = createWorkerScopeDouble();

    const transport = resolveWorkerScopeTransport(scope);

    // A truthy transport could still fail to reach its scope.
    transport.post("frame", []);
    expect(scope).toHaveProperty("postMessage");
    const posted = Reflect.get(scope, "postMessage");
    expect(posted).toHaveBeenCalledWith("frame", []);
  });

  it("throws on a window, naming the module and the thread", () => {
    const windowDouble = createWindowDouble();

    expect(typeof Reflect.get(windowDouble, "postMessage")).toBe("function");
    expect(typeof Reflect.get(windowDouble, "addEventListener")).toBe(
      "function",
    );
    expect(typeof Reflect.get(windowDouble, "removeEventListener")).toBe(
      "function",
    );
    expect(() => resolveWorkerScopeTransport(windowDouble)).toThrow(
      /epic-runtime-worker-entry/,
    );
    expect(() => resolveWorkerScopeTransport(createWindowDouble())).toThrow(
      /main thread/,
    );
  });

  it("throws on a scope that cannot exchange messages at all", () => {
    expect(() =>
      resolveWorkerScopeTransport({ importScripts: vi.fn() }),
    ).toThrow(/cannot send or receive messages/);
  });

  it("reads `document` through the prototype chain", () => {
    // Deliberately NOT a faithful model of any real scope: it carries
    // `importScripts` so that the `document` marker is the ONLY thing left
    // that can reject it. Without that member the guard rejects on the missing
    // marker instead, and this test passes under an own-property read of
    // `document` too - which is what it is here to rule out. A real scope
    // whose `document` is inherited is the worker shim's `self`, a plain
    // object whose prototype IS the jsdom global.
    const inheritedDocument: object = Object.create({
      document: { title: "" },
    });
    Object.assign(inheritedDocument, {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      importScripts: vi.fn(),
    });

    expect(
      Object.prototype.hasOwnProperty.call(inheritedDocument, "document"),
    ).toBe(false);
    expect(Reflect.get(inheritedDocument, "document")).toBeDefined();
    expect(() => resolveWorkerScopeTransport(inheritedDocument)).toThrow(
      /main thread/,
    );
  });
});
