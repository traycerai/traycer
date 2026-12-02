import { describe, expect, it, vi } from "vitest";
import { appLogger } from "@/lib/logger";
import {
  runWhenRouterSettled,
  type SettlingRouter,
} from "@/lib/router-settled";

function deferred(): { readonly promise: Promise<void>; resolve(): void } {
  let resolveDeferred = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    resolveDeferred = resolve;
  });
  return { promise, resolve: resolveDeferred };
}

function createPendingRouter(): SettlingRouter & {
  startLoad(): void;
  resolveLoad(): void;
} {
  let status: "pending" | "idle" = "pending";
  const listeners = new Set<() => void>();
  return {
    get state() {
      return { status };
    },
    subscribe: (_eventType, listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    startLoad: () => {
      status = "pending";
    },
    resolveLoad: () => {
      status = "idle";
      for (const listener of Array.from(listeners)) listener();
    },
  };
}

describe("runWhenRouterSettled", () => {
  it("reports a failed task and continues in order after a later task's load settles", async () => {
    const router = createPendingRouter();
    const order: Array<string> = [];
    const failure = new Error("deferred task failed");
    const secondLoadStarted = deferred();
    const thirdTaskRan = deferred();
    const error = vi
      .spyOn(appLogger, "error")
      .mockImplementation(() => undefined);

    runWhenRouterSettled(router, () => {
      order.push("first");
      throw failure;
    });
    runWhenRouterSettled(router, () => {
      order.push("second");
      router.startLoad();
      secondLoadStarted.resolve();
    });
    runWhenRouterSettled(router, () => {
      order.push("third");
      thirdTaskRan.resolve();
    });

    router.resolveLoad();
    await secondLoadStarted.promise;

    expect(order).toEqual(["first", "second"]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(expect.any(String), {}, failure);

    router.resolveLoad();
    await thirdTaskRan.promise;

    expect(order).toEqual(["first", "second", "third"]);
  }, 2_000);
});
