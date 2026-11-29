import { INERT_ROOT_STATE_PORT } from "@/stores/epics/open-epic/test-support/root-state-port-fixture";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { DesktopMenuCommandPayload } from "@/lib/windows/types";
import { vi, type MockInstance } from "vitest";

export interface FakeReloadMenu {
  handler: ((payload: DesktopMenuCommandPayload) => void) | null;
  readonly reloadWindow: MockInstance<(ignoreCache: boolean) => Promise<void>>;
  onCommand(handler: (payload: DesktopMenuCommandPayload) => void): {
    dispose(): void;
  };
  emit(command: DesktopMenuCommandPayload["command"]): void;
}

export function createReloadMenu(): FakeReloadMenu {
  return {
    handler: null,
    reloadWindow: vi.fn(() => Promise.resolve()),
    onCommand(handler) {
      this.handler = handler;
      return {
        dispose: () => {
          this.handler = null;
        },
      };
    },
    emit(command) {
      this.handler?.({ command, windowId: "window-1" });
    },
  };
}

export function buildDirtyHandle(epicId: string): OpenEpicStoreHandle {
  const state = {
    isDirty: true,
    unsyncedQueueSize: 1,
    writeCommands: [],
    hostTransportStatus: "open",
    snapshotMeta: null,
    discardUnsyncedEdits: () => undefined,
  };
  const storeCallable = (_selector: unknown): unknown => state;
  const storeBase: unknown = Object.assign(storeCallable, {
    getState: () => state as never,
    subscribe: () => () => undefined,
  });
  return {
    epicId,
    userId: null,
    hostId: "test-host",
    projection: {
      accept: () => null,
      apply: () => {},
      reject: () => {},
    },
    body: { applyDocUpdate: () => {}, applyAwareness: () => {} },
    store: storeBase as OpenEpicStoreHandle["store"],
    dispose: () => undefined,
    detachTransport: () => undefined,
    requestFreshSnapshot: () => undefined,
    wakeTransport: () => undefined,
    isClean: () => false,
    hotArtifactRoomIdsForTests: () => [],
    ...INERT_ROOT_STATE_PORT,
  };
}
