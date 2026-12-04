import { beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  invoke: vi.fn(() => Promise.resolve()),
  sendSync: vi.fn(),
  on: vi.fn(),
}));

vi.mock("electron", () => ({ ipcRenderer: ipc }));

import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import { buildMenuBridge } from "../menu-bridge";

describe("menu reload selection bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipc.sendSync.mockReturnValue({ ok: true });
  });
  it("reports open and close synchronously with their input modality", () => {
    const bridge = buildMenuBridge();

    bridge.menu.reportMenuSession("open", "mouse");
    bridge.menu.reportMenuSession("close", "mouse");
    bridge.menu.reportMenuSession("open", "keyboard");
    bridge.menu.reportMenuSession("close", "keyboard");

    expect(ipc.sendSync.mock.calls).toEqual([
      [
        RunnerHostInvoke.menuExecuteItem,
        {
          kind: "menuSession",
          phase: "open",
          modality: "mouse",
        },
      ],
      [
        RunnerHostInvoke.menuExecuteItem,
        {
          kind: "menuSession",
          phase: "close",
          modality: "mouse",
        },
      ],
      [
        RunnerHostInvoke.menuExecuteItem,
        {
          kind: "menuSession",
          phase: "open",
          modality: "keyboard",
        },
      ],
      [
        RunnerHostInvoke.menuExecuteItem,
        {
          kind: "menuSession",
          phase: "close",
          modality: "keyboard",
        },
      ],
    ]);
  });

  it("uses sync reload execution only for mouse Reload and Force Reload", async () => {
    const bridge = buildMenuBridge();

    await bridge.menu.executeItem(7, "view/0", "mouse");
    await bridge.menu.executeItem(7, "view/1", "mouse");
    await bridge.menu.executeItem(7, "view/0", "keyboard");
    await bridge.menu.executeItem(7, "view/2", "mouse");

    expect(ipc.sendSync.mock.calls).toEqual([
      [
        RunnerHostInvoke.menuExecuteItem,
        { kind: "mouseMenuReload", revision: 7, itemId: "view/0" },
      ],
      [
        RunnerHostInvoke.menuExecuteItem,
        { kind: "mouseMenuReload", revision: 7, itemId: "view/1" },
      ],
    ]);
    expect(ipc.invoke.mock.calls).toEqual([
      [RunnerHostInvoke.menuExecuteItem, 7, "view/0"],
      [RunnerHostInvoke.menuExecuteItem, 7, "view/2"],
    ]);
  });

  it("rejects a stale synchronous reload response with its serialized error", async () => {
    ipc.sendSync.mockReturnValue({
      ok: false,
      error: "The application menu changed. Open it again to continue.",
    });
    const bridge = buildMenuBridge();

    await expect(bridge.menu.executeItem(7, "view/0", "mouse")).rejects.toThrow(
      "The application menu changed. Open it again to continue.",
    );
  });
});
