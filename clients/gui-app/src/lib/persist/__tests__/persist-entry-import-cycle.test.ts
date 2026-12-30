import { describe, expect, it, vi } from "vitest";

/**
 * The persistence entry can reach the staged sandbox store while it is still
 * evaluating, and that store registers with the entry as it is built. A build
 * that gets this order wrong throws before the app draws.
 */
describe("persistence entry import order", () => {
  it("evaluates and registers the staged sandbox store when the entry is imported first", async () => {
    vi.resetModules();
    const persist = await import("@/lib/persist");
    const staged = await import("@/stores/composer/staged-sandbox-store");
    const rehydrate = vi.spyOn(
      staged.useStagedSandboxStore.persist,
      "rehydrate",
    );

    // Another window saved a pending send.
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: persist.persistKey(persist.STORE_KEYS.stagedSandboxSend),
        newValue: "{}",
      }),
    );

    expect(rehydrate).toHaveBeenCalledTimes(1);
  });
});
