import { INERT_ARTIFACT_RECORDS } from "@/stores/epics/open-epic/test-support/root-state-port-fixture";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { DesktopMenuCommandPayload } from "@/lib/windows/types";
import { vi, type MockInstance } from "vitest";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  holdOpeningText,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import { createStore, type StoreApi } from "zustand";

export interface FakeReloadMenu {
  handler: ((payload: DesktopMenuCommandPayload) => void) | null;
  readonly requestWindowReload: MockInstance<
    (ignoreCache: boolean) => Promise<void>
  >;
  readonly respondToWindowReload: MockInstance<
    (requestId: string, decision: "confirm" | "cancel") => Promise<void>
  >;
  readonly operationOrder: string[];
  readonly availabilityChanges: boolean[];
  onCommand(handler: (payload: DesktopMenuCommandPayload) => void): {
    dispose(): void;
  };
  onWindowReloadCommand(
    handler: (payload: DesktopMenuCommandPayload) => void,
  ): {
    dispose(): void;
  };
  setWindowReloadDialogAvailable(available: boolean): void;
  emit(
    command: DesktopMenuCommandPayload["command"],
    reloadRequestId: string | undefined,
  ): void;
}

export function createReloadMenu(): FakeReloadMenu {
  return {
    handler: null,
    requestWindowReload: vi.fn(() => Promise.resolve()),
    respondToWindowReload: vi.fn(() => Promise.resolve()),
    operationOrder: [],
    availabilityChanges: [],
    onCommand(_handler) {
      return { dispose: () => undefined };
    },
    onWindowReloadCommand(handler) {
      this.operationOrder.push("subscribe");
      this.handler = handler;
      return {
        dispose: () => {
          this.operationOrder.push("unsubscribe");
          if (this.handler === handler) this.handler = null;
        },
      };
    },
    setWindowReloadDialogAvailable(available) {
      this.operationOrder.push(available ? "available" : "unavailable");
      this.availabilityChanges.push(available);
    },
    emit(command, reloadRequestId) {
      this.handler?.({
        command,
        windowId: "window-1",
        ...(reloadRequestId === undefined ? {} : { reloadRequestId }),
      });
    },
  };
}

export function buildDirtyHandle(epicId: string): OpenEpicStoreHandle {
  const state: DirtyHandleState = {
    isDirty: true,
    unsyncedQueueSize: 1,
    writeCommands: [],
    hostTransportStatus: "open",
    snapshotMeta: null,
    chatRecordListAnswerSequence: createStore<number>(() => 0),
    discardUnsyncedEdits: () => undefined,
  };
  return buildHandle(epicId, state, () => () => undefined);
}

export function buildMutableDirtyHandle(epicId: string): {
  readonly handle: OpenEpicStoreHandle;
  readonly setDirty: (dirty: boolean) => void;
} {
  const state: DirtyHandleState = {
    isDirty: false,
    unsyncedQueueSize: 0,
    writeCommands: [],
    hostTransportStatus: "open",
    snapshotMeta: null,
    chatRecordListAnswerSequence: createStore<number>(() => 0),
    discardUnsyncedEdits: () => undefined,
  };
  const listeners = new Set<() => void>();
  const handle = buildHandle(epicId, state, (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  return {
    handle,
    setDirty: (dirty) => {
      state.isDirty = dirty;
      state.unsyncedQueueSize = dirty ? 1 : 0;
      for (const listener of listeners) listener();
    },
  };
}

interface DirtyHandleState {
  isDirty: boolean;
  unsyncedQueueSize: number;
  readonly writeCommands: unknown[];
  readonly hostTransportStatus: "open";
  readonly snapshotMeta: null;
  readonly chatRecordListAnswerSequence: StoreApi<number>;
  readonly discardUnsyncedEdits: () => undefined;
}

function buildHandle(
  epicId: string,
  state: DirtyHandleState,
  subscribe: (listener: () => void) => () => void,
): OpenEpicStoreHandle {
  const storeCallable = (_selector: unknown): unknown => state;
  const storeBase: unknown = Object.assign(storeCallable, {
    getState: () => state as never,
    subscribe,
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
    ...INERT_ARTIFACT_RECORDS,
  };
}

/**
 * A new task's first message waiting for its computer, with text typed for the
 * next one. Answers the chat id its opening is recorded under.
 */
export function holdTypedOpening(): string {
  const sendId = "send-reload";
  const chatId = pendingSandboxSendChatId(sendId);
  const content = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "next" }] }],
  };
  recordOpeningSend({
    sendId,
    epicId: "epic-opening",
    instanceId: "opening-tile",
    content,
    settings: PICKED_SETTINGS,
    createdAt: 1_000,
    typed: null,
    selection: null,
  });
  holdOpeningText(chatId, content);
  return chatId;
}
