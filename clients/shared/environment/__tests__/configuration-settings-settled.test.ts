import { describe, expect, it } from "vitest";
import { ITEM_ROUTE_KINDS } from "../authn-environment-schemas";
import {
  EnvironmentTransportError,
  type EnvironmentCloud,
} from "../environment-cloud";
import {
  readConfigurationItemKind,
  readConfigurationItemsSettled,
} from "../configuration-settings";

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve = (_value: T): void => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("readConfigurationItemsSettled", () => {
  it("waits for a held page before rejecting another page's 401", async () => {
    const heldStarted = deferred<void>();
    const releaseHeld = deferred<void>();
    const events: string[] = [];
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.test",
      bearer: { kind: "cloud", getBearerToken: () => "synthetic-bearer" },
      onOriginSignIn: () => true,
      transport: async ({ url }) => {
        const kind = new URL(url).searchParams.get("kind");
        if (kind === ITEM_ROUTE_KINDS[0]) {
          return { status: 401, text: "{}" };
        }
        if (kind === ITEM_ROUTE_KINDS[1]) {
          heldStarted.resolve();
          await releaseHeld.promise;
          events.push("held-page-finished");
          return { status: 200, text: JSON.stringify({ items: [] }) };
        }
        return {
          status: 400,
          text: JSON.stringify({ code: "kind_not_item_route" }),
        };
      },
    };
    const reading = readConfigurationItemsSettled(cloud, "environment-a").then(
      () => {
        events.push("read-finished");
      },
      (error: unknown) => {
        events.push("read-rejected");
        throw error;
      },
    );
    const rejected = expect(reading).rejects.toThrow();

    await heldStarted.promise;
    releaseHeld.resolve();
    await rejected;

    expect(events).toEqual(["held-page-finished", "read-rejected"]);
  });

  it("sends nothing when a single-kind read starts on an already-aborted signal", async () => {
    let bearerReads = 0;
    let transportCalls = 0;
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.test",
      bearer: {
        kind: "cloud",
        getBearerToken: () => {
          bearerReads += 1;
          return "synthetic-bearer";
        },
      },
      onOriginSignIn: () => true,
      transport: async () => {
        transportCalls += 1;
        return { status: 200, text: JSON.stringify({ items: [] }) };
      },
    };
    const controller = new AbortController();
    const reason = new DOMException("Cancelled before send.", "AbortError");
    controller.abort(reason);

    await expect(
      readConfigurationItemKind(
        cloud,
        "environment-a",
        "sandbox_defaults",
        [],
        controller.signal,
      ),
    ).rejects.toBeInstanceOf(EnvironmentTransportError);

    expect(bearerReads).toBe(0);
    expect(transportCalls).toBe(0);
  });
});
