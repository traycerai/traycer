import { useSyncExternalStore } from "react";
import { vi } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { EpicNodeKind } from "@/lib/artifacts/node-display";

export interface TestRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  /** The real record field's type, so an unopenable kind fails to compile. */
  readonly type: EpicNodeKind;
  readonly hostId: string;
}

export const HOST_ID = "host-1";

// `useEpicArtifactRecords` (`@/lib/epic-selectors`) is a controllable
// external store so a case can mount with NO records and push one in later,
// under `act`, and have the hook re-render on it - the same pattern
// `epic-tab-route-recency-wait.test.tsx` uses for its home reading.
const recordsStore = vi.hoisted(() => {
  let records: ReadonlyArray<TestRecord> = [];
  const listeners = new Set<() => void>();
  return {
    get: () => records,
    set(next: ReadonlyArray<TestRecord>): void {
      records = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

const openEpicHandleState = vi.hoisted(() => ({
  setLastFocusedArtifactId: vi.fn(),
  setLastFocusedThreadId: vi.fn(),
  chats: { byId: {}, allIds: [] },
  chatRecordRefs: { byKey: {} },
  chatRetractions: {},
  chatMigration: {
    generation: null,
    seq: null,
    result: null,
    lastFinished: null,
  },
  artifacts: { byId: {}, allIds: [] },
  deletedArtifacts: { byId: {}, allIds: [] },
}));

// Controllable so a case can start cold (no snapshot yet) and flip loaded
// mid-test, matching `useEpicArtifactRecords`'s own controllable-store
// pattern above.
const snapshotLoadedState = vi.hoisted(() => ({ loaded: true }));

// Whether the epic's chat record list has answered; a case starts it unanswered
// and answers it together with the record it pushes.
const chatListState = vi.hoisted(() => ({ authoritative: true }));

vi.mock("@/providers/use-open-epic-handle", async () => {
  const { createStore } = await import("zustand/vanilla");
  const handle = { store: createStore(() => openEpicHandleState) };
  return {
    useOpenEpicHandle: () => handle,
    useMaybeOpenEpicHandle: () => handle,
  };
});

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => HOST_ID,
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => null };
});

// A settled cloud list lets the route reconcile the host's records.
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >();
  return {
    ...actual,
    useCloudChatList: () => ({
      data: { chats: [] as ReadonlyArray<CloudChatSummary> },
      isEnabled: true,
      isSuccess: true,
      isError: false,
      isPending: false,
      isFetching: false,
      error: null,
    }),
    useCloudChatHasCloudAuthorization: () => true,
  };
});

// The first id of a route that names a chat's second cloud id, once the host
// has answered; `null` before, and for every other route.
const continuedChat = vi.hoisted(() => {
  let firstId: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => firstId,
    set(next: string | null): void {
      firstId = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock("@/hooks/chats/use-continued-chat", () => ({
  useExplicitContinuedChat: () => ({
    firstId: useSyncExternalStore(continuedChat.subscribe, continuedChat.get),
    waiting: false,
  }),
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  epicNodeRecency: () => ({}),
  useEpicArtifactRecords: (): ReadonlyArray<TestRecord> =>
    useSyncExternalStore(recordsStore.subscribe, recordsStore.get),
  useEpicChatRecordListAuthoritative: () => chatListState.authoritative,
  useEpicChatRecordListFailed: () => false,
  useEpicLastFocusedArtifactId: () => null,
  useEpicSnapshotLoaded: () => snapshotLoadedState.loaded,
  useEpicShown: () => snapshotLoadedState.loaded,
}));

export function record(
  over: Partial<TestRecord> & { readonly id: string },
): TestRecord {
  return {
    parentId: null,
    name: over.id,
    type: "spec",
    hostId: HOST_ID,
    ...over,
  };
}

export {
  recordsStore,
  openEpicHandleState,
  snapshotLoadedState,
  chatListState,
  continuedChat,
};
