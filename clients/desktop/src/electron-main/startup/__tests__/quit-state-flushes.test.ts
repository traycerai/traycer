import { expect, it, vi } from "vitest";
import { QUIT_STATE_FLUSH_TIMEOUT_MS, QuitGate } from "../quit-gate";
import { quitStateFlushes } from "../quit-state-flushes";

const never = (): Promise<void> => new Promise(() => undefined);

it.each(["window file", "records"] as const)(
  "quits at the time limit while the %s cannot finish saving, with the other saved",
  async (hung) => {
    const windows = {
      flush: vi.fn(hung === "window file" ? never : () => Promise.resolve()),
      isDrained: () => hung !== "window file",
      changeCount: () => 1,
    };
    const service = {
      flush: vi.fn(hung === "records" ? never : () => Promise.resolve()),
      isDrained: () => hung !== "records",
      unsavedStores: () => [],
    };
    const limit = Promise.withResolvers<() => void>();
    const quit = vi.fn();
    const gate = new QuitGate({
      ...quitStateFlushes({
        windows,
        service,
        geometry: { flushLatest: () => Promise.resolve() },
        endPicksCopy: () => Promise.resolve(),
      }),
      flushTimeoutMs: QUIT_STATE_FLUSH_TIMEOUT_MS,
      schedule: (_delayMs, callback) => {
        limit.resolve(callback);
        return { cancel: () => undefined };
      },
      quit,
    });

    gate.release(Promise.resolve());
    const reachLimit = await limit.promise;
    expect(windows.flush).toHaveBeenCalledTimes(1);
    expect(service.flush).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();

    reachLimit();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  },
);
