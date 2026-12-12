import { describe, expect, it } from "vitest";
import {
  WindowRegistry,
  type RegistryManagedWindow,
} from "../../windows/window-registry";
import { handleAppActivate } from "../app-activate";

class StubWindow implements RegistryManagedWindow {
  readonly webContents = { id: 1 };
  close(): void {}
  destroy(): void {}
  focus(): void {}
  getTitle(): string {
    return "";
  }
  isMaximized(): boolean {
    return false;
  }
  minimize(): void {}
  maximize(): void {}
  unmaximize(): void {}
  isDestroyed(): boolean {
    return false;
  }
  isFocused(): boolean {
    return false;
  }
  isVisible(): boolean {
    return false;
  }
  show(): void {}
  on(): void {}
  off(): void {}
}

describe("handleAppActivate", () => {
  it("neither creates a window nor rejects while an authorized exit is under way, and opens one again once it is lifted", async () => {
    const registry = new WindowRegistry<StubWindow>({
      createWindow: () => new StubWindow(),
      loadWindow: async () => undefined,
    });
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);
    const activate = (): void =>
      handleAppActivate({
        focusMru: () => registry.focusMru(),
        isRefusingNewWindows: () => registry.isRefusingNewWindows(),
        openWindowWithoutLiveWindow: () => {
          void registry.create({ initialRoute: null, beforeLoad: null });
        },
      });
    try {
      registry.refuseNewWindows(true);
      activate();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(registry.records()).toEqual([]);
      expect(rejections).toEqual([]);

      registry.refuseNewWindows(false);
      activate();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(registry.records()).toHaveLength(1);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });
});
