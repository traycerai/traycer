/**
 * Viewport-parity acceptance criterion for Phase 1.1: the narrow-viewport
 * rename path never had a local update at all before the optimistic overlay,
 * so this pins that `useSwitcherRename` now stamps + retires it exactly like
 * the desktop tab-strip rename does.
 *
 * Mocks ONLY the network layer (the chat and artifact rename mutation hooks,
 * the raw terminal rename mutation, and the session host client);
 * `useOpenEpicHandle`
 * is backed by a REAL `createOpenEpicStore` session so `beginRenameMutation` /
 * `retirePendingMutation` run for real against a served lane task.
 *
 * Call sites use `void mutateAsync(vars).then(landed, failed)`, and
 * `retirePendingMutation` takes a required `outcome` argument. Mocks below
 * expose `mutateAsync` returning a controllable Promise instead of a
 * synchronous `mutate`.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { createArtifactInDocForTests } from "@/stores/epics/open-epic/__tests__/projection-helpers-test-shims";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  listChatRecords,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { dispatchEpicWriteCommand } from "@/stores/epics/open-epic/runtime/epic-write-command-dispatch";
import { readWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";

const mocks = vi.hoisted(() => ({
  handle: { current: null as OpenedStoreForTest | null },
  chatCalls: [] as {
    readonly chatId: string;
    readonly title: string;
    readonly hostId: string | null;
  }[],
  artifactCalls: [] as {
    readonly artifactId: string;
    readonly title: string;
  }[],
  terminalCalls: [] as { readonly sessionId: string; readonly title: string }[],
  /** The `{hostId}` target each `useEpicRecordMutationClient()(...)` call
   * resolved, in call order - lets a test pin that the terminal rename
   * client follows the caller-supplied hostId, not the ambient session. */
  recordMutationClientCalls: [] as { readonly hostId: string | null }[],
  settleAs: "success",
  /**
   * One settle function per `mutateAsync` call, in call order - a queue
   * rather than a single slot, so a test firing two consecutive renames can
   * settle each independently and assert BOTH stamps retire.
   */
  pendingSettles: [] as (() => void)[],
}));

/** Await two microtask turns - enough for `resolve()`/`reject()` to run the
 * chained `.then(landed, failed)` handler in the hook under test. */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function makeMutateAsync<TVariables>(
  onCall: (variables: TVariables) => void,
): (variables: TVariables) => Promise<void> {
  return (variables: TVariables) => {
    onCall(variables);
    return new Promise<void>((resolve, reject) => {
      mocks.pendingSettles.push(() => {
        if (mocks.settleAs === "success") {
          resolve();
        } else {
          reject(new Error("mock mutation failure"));
        }
      });
    });
  };
}

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => mocks.handle.current,
  useOpenEpicHandle: () => {
    if (mocks.handle.current === null) throw new Error("no handle seeded");
    return mocks.handle.current;
  },
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicRenameChat: () => ({
    mutateAsync: makeMutateAsync(
      (variables: {
        readonly chatId: string;
        readonly title: string;
        readonly hostId: string | null;
      }) => {
        mocks.chatCalls.push({
          chatId: variables.chatId,
          title: variables.title,
          hostId: variables.hostId,
        });
      },
    ),
  }),
}));

vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({
    mutate: (variables: {
      readonly sessionId: string;
      readonly title: string;
    }) => {
      mocks.terminalCalls.push(variables);
    },
  }),
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));

// The terminal rename client now resolves through the caller-supplied
// `hostId` (`useEpicRecordMutationClient`), not the ambient session client -
// mocked here as its own seam so a test can pin which target it was asked to
// resolve, independent of `useTerminalRenameFor`'s own mock above (which
// ignores whatever client it is constructed with).
vi.mock("@/hooks/epic/use-epic-record-mutation-client", () => ({
  useEpicRecordMutationClient:
    () =>
    (target: { readonly hostId: string | null }): null => {
      mocks.recordMutationClientCalls.push(target);
      return null;
    },
}));

import { useSwitcherRename } from "@/components/epic-canvas/mobile/use-switcher-rename";

const EPIC_ID = "epic-1";
const HOST_ID = "host-1";
/** A same-id clone's host, distinct from the local projection's `HOST_ID`. */
const OTHER_HOST_ID = "host-2";

const SPEC_ID = "spec-1";
const CHAT_ID = "chat-1";

/**
 * A real `HostRequester` wired to an in-memory `MockHostMessenger`, in place
 * of the `mutateAsync` control the retired `use-epic-node-mutations` mock
 * used to hand tests. `epic.renameArtifact` is the one handler these suites
 * drive - `pendingSettles` and `artifactCalls` are the SAME hoisted queues
 * the chat mock still pushes into, so a test that mixes tile types
 * sees one call-order queue regardless of which path produced each entry.
 */
function buildCommandRequester(): HostRequester<HostRpcRegistry> {
  const entry: HostDirectoryEntry = {
    hostId: HOST_ID,
    label: HOST_ID,
    kind: "local",
    websocketUrl: "ws://127.0.0.1:0",
    version: "1.5.0",
    transportDialability: "dialable",
  };
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "epic.renameArtifact": (params) => {
      mocks.artifactCalls.push({
        artifactId: params.artifactId,
        title: params.title,
      });
      return new Promise((resolve, reject) => {
        mocks.pendingSettles.push(() => {
          if (mocks.settleAs === "success") {
            resolve({ updated: true });
          } else {
            reject(new Error("mock mutation failure"));
          }
        });
      });
    },
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (candidateHostId) =>
      candidateHostId === entry.hostId ? entry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${entry.hostId}`,
      handlers,
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(entry);
}

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeLegacyMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Epic test",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

/** A session on the `@1` arm, over an empty root document. */
function newLegacySession(): OpenedStoreForTest {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand: (commandId, intent) =>
      dispatchEpicWriteCommand(
        {
          epicId: EPIC_ID,
          requester: () => buildCommandRequester(),
          owner: AUTHENTICATED_USER_FIXTURE_ID,
        },
        commandId,
        intent,
      ),
  });
  if (captured.value === null) throw new Error("factory not invoked");
  // Open before the snapshot: opening after it would clear the root
  // snapshot's freshness for this open cycle, and writes would stall.
  captured.value.onConnectionStatus("open", null, false, null);
  captured.value.onSnapshot(
    makeLegacyMeta(),
    Y.encodeStateAsUpdate(new Y.Doc()),
  );
  return handle;
}

function newSession(): OpenedStoreForTest {
  const driver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic test",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: driver.factories,
    writeCommand: (commandId, intent) =>
      dispatchEpicWriteCommand(
        {
          epicId: EPIC_ID,
          requester: () => buildCommandRequester(),
          owner: AUTHENTICATED_USER_FIXTURE_ID,
        },
        commandId,
        intent,
      ),
  });
  driver.serve(
    laneTask({
      title: "Epic test",
      permissionRole: "editor",
      artifactRecords: [
        laneArtifactRecord({
          id: SPEC_ID,
          kind: "spec",
          title: "New spec",
          parentId: null,
          revision: 1,
        }),
      ],
    }),
  );
  listChatRecords(handle, [
    listedChatRecord({
      chatId: CHAT_ID,
      title: "New chat",
      parentChatId: null,
      ownerUserId: AUTHENTICATED_USER_FIXTURE_ID,
      originHostId: HOST_ID,
      docResident: true,
    }),
  ]);
  return handle;
}

describe("useSwitcherRename", () => {
  afterEach(() => {
    mocks.chatCalls = [];
    mocks.artifactCalls = [];
    mocks.terminalCalls = [];
    mocks.recordMutationClientCalls = [];
    mocks.pendingSettles = [];
    mocks.settleAs = "success";
    mocks.handle.current?.dispose();
    mocks.handle.current = null;
  });

  it("stamps a trimmed optimistic rename before the RPC fires, and marks it landed (not deleted) once the RPC settles OK", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = SPEC_ID;
    const { result, unmount } = renderHook(() =>
      useSwitcherRename(EPIC_ID, HOST_ID),
    );

    act(() => {
      result.current("artifact", id, "  Trimmed title  ");
    });

    // The hook's own trim, same as `beginRenameMutation`'s.
    expect(mocks.artifactCalls).toEqual([
      { artifactId: id, title: "Trimmed title" },
    ]);
    // Optimistic value is visible BEFORE the RPC has settled.
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Trimmed title",
    );
    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });

    // A "landed" retire is NOT a deletion (item 8 of the contract): the
    // entry survives until the records lane echoes the ack, so the row keeps
    // showing the optimistic value here. If the hook wired success to
    // `retirePendingMutation(id, "failed")` instead of `"landed"` by
    // mistake, this would immediately revert to "New spec" and fail.
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Trimmed title",
    );
    unmount();
  });

  // Kept on the `@1` arm until it is removed: while that arm ships, "the rename
  // writes nothing to the document" is a claim about the document.
  it("on the @1 arm, stamps a trimmed optimistic rename and writes nothing to the root document", async () => {
    const handle = newLegacySession();
    mocks.handle.current = handle;
    const id = createArtifactInDocForTests(handle.doc, "spec", null);
    const { result, unmount } = renderHook(() =>
      useSwitcherRename(EPIC_ID, HOST_ID),
    );

    act(() => {
      result.current("artifact", id, "  Trimmed title  ");
    });

    // The hook's own trim, same as `beginRenameMutation`'s.
    expect(mocks.artifactCalls).toEqual([
      { artifactId: id, title: "Trimmed title" },
    ]);
    // Optimistic value is visible BEFORE the RPC has settled.
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Trimmed title",
    );
    // No doc write at any point: the row's authoritative Y.Doc entry is
    // untouched, only the in-memory overlay changed.
    const rawArtifactsMap = handle.doc.getMap("epic").get("artifacts");
    if (!(rawArtifactsMap instanceof Y.Map)) throw new Error("expected map");
    const artifactsMap: Y.Map<unknown> = rawArtifactsMap;
    const rawEntry = artifactsMap.get(id);
    if (!(rawEntry instanceof Y.Map)) throw new Error("expected entry");
    const entry: Y.Map<unknown> = rawEntry;
    expect(entry.get("title")).toBe("New spec");

    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });

    // A "landed" retire is NOT a deletion (item 8 of the contract): the
    // entry survives until the host echoes the ack, so the row keeps
    // showing the optimistic value here. If the hook wired success to
    // `retirePendingMutation(id, "failed")` instead of `"landed"` by
    // mistake, this would immediately revert to "New spec" and fail.
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Trimmed title",
    );
    unmount();
  });

  it("retires the pending mutation on a FAILED settle too (settle and rollback are the same call)", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    mocks.settleAs = "error";
    const id = SPEC_ID;
    const { result, unmount } = renderHook(() =>
      useSwitcherRename(EPIC_ID, HOST_ID),
    );

    act(() => {
      result.current("artifact", id, "Failed rename");
    });
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Failed rename",
    );

    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });

    expect(handle.store.getState().artifacts.byId[id].title).toBe("New spec");
    unmount();
  });

  it("retire still fires after the hook's component UNMOUNTS before settle", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    // An ERROR settle is used here (not the default success) because only
    // a failed retire is immediately OBSERVABLE through the store (it
    // deletes the entry outright) - a landed retire keeps the row showing
    // the optimistic value either way, which would prove nothing about
    // whether retire actually ran post-unmount.
    mocks.settleAs = "error";
    const id = SPEC_ID;
    const { result, unmount } = renderHook(() =>
      useSwitcherRename(EPIC_ID, HOST_ID),
    );

    act(() => {
      result.current("artifact", id, "Unmount-race rename");
    });
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Unmount-race rename",
    );

    // The component is gone before the RPC promise settles. Retire is
    // driven by the mutateAsync promise chain, not by a React effect
    // cleanup, so it must still land against the (still-alive) store.
    unmount();

    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });

    expect(handle.store.getState().artifacts.byId[id].title).toBe("New spec");
  });

  it("rejects a second mobile artifact rename while the first stamp is occupied", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    mocks.settleAs = "error";
    const id = SPEC_ID;
    const { result } = renderHook(() => useSwitcherRename(EPIC_ID, HOST_ID));

    act(() => {
      result.current("artifact", id, "First");
      result.current("artifact", id, "Second");
    });
    expect(handle.store.getState().artifacts.byId[id].title).toBe("First");
    expect(mocks.artifactCalls).toEqual([{ artifactId: id, title: "First" }]);

    const state = handle.store.getState();
    const command = state.writeCommands.at(0);
    const settle = mocks.pendingSettles.at(0);
    if (command === undefined || settle === undefined) {
      throw new Error("expected the first rename to be in flight");
    }
    await act(async () => {
      const terminal = state.waitForWriteCommand(command.commandId);
      settle();
      expect((await terminal).state).toBe("rejected");
    });
    await waitFor(() => {
      expect(readWriteFieldBusy(handle, "rename", id)).toBe(false);
    });
    expect(handle.store.getState().artifacts.byId[id].title).toBe("New spec");
    expect(mocks.artifactCalls).toEqual([{ artifactId: id, title: "First" }]);
  });

  it("routes a chat rename through beginRenameMutation and the chat mutation", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const chatId = CHAT_ID;
    const { result, unmount } = renderHook(() =>
      useSwitcherRename(EPIC_ID, HOST_ID),
    );

    // AWAITED: the overlay stamp is minted by the worker's queue, so the
    // mutation fires only after that round trip resolves. A synchronous `act`
    // here asserts on a chain still in flight and reads an empty call list.
    await act(async () => {
      result.current("chat", chatId, "New chat name");
      await flushMicrotasks();
    });

    expect(mocks.chatCalls).toEqual([
      { chatId, title: "New chat name", hostId: HOST_ID },
    ]);
    expect(mocks.artifactCalls).toEqual([]);
    unmount();
  });

  it("resolves the terminal rename client through the caller-supplied hostId, not the ambient session client", () => {
    const handle = newSession();
    mocks.handle.current = handle;
    renderHook(() => useSwitcherRename(EPIC_ID, HOST_ID));

    // `useEpicSessionHostClient` (mocked to `null` for this whole suite) is
    // no longer what `useTerminalRenameFor` is built from - the hook must
    // resolve through `useEpicRecordMutationClient()({hostId})` instead, so
    // the caller-supplied host is what decides the client even though the
    // ambient session client stays null throughout this file.
    expect(mocks.recordMutationClientCalls).toEqual([{ hostId: HOST_ID }]);
  });

  it("a raw terminal never stamps the overlay - it routes to the terminal mutation only", () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const { result, unmount } = renderHook(() =>
      useSwitcherRename(EPIC_ID, HOST_ID),
    );

    act(() => {
      result.current("terminal", "session-1", "New terminal name");
    });

    expect(mocks.terminalCalls).toEqual([
      { sessionId: "session-1", title: "New terminal name" },
    ]);
    expect(mocks.artifactCalls).toEqual([]);
    expect(mocks.chatCalls).toEqual([]);
    unmount();
  });

  // A same-id clone on another host must not receive this rename's overlay:
  // there is no local row on `OTHER_HOST_ID` for `beginRenameMutation` to
  // patch, so the RPC must still fire (scoped to the caller's own hostId)
  // while the LOCAL projection's row - hosted on `HOST_ID` - stays untouched.
  it("skips the optimistic overlay for a chat whose local projection is bound to ANOTHER host than the one this rename targets", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const chatId = CHAT_ID;
    // Give the local projection an explicit owner host distinct from the
    // rename's target: a same-id row this session actually holds, for
    // `HOST_ID`, while the rename below targets `OTHER_HOST_ID`.
    handle.store.getState().applyChatRecords(
      [
        {
          chatId,
          ownerUserId: "user-a",
          originHostId: HOST_ID,
          title: "Local projection chat",
          isTitleEditedByUser: false,
          parentChatId: null,
          createdAt: 1,
          updatedAt: 2,
          archived: false,
          archivedAt: null,
          runSettingsSummary: "claude",
          revision: 1,
          visibility: "private",
          origin: "own",
          docResident: false,
          evicted: false,
          pendingMove: false,
        },
      ],
      null,
    );
    const { result, unmount } = renderHook(() =>
      useSwitcherRename(EPIC_ID, OTHER_HOST_ID),
    );

    await act(async () => {
      result.current("chat", chatId, "Renamed on the other host");
      await flushMicrotasks();
    });

    // The RPC still fires, scoped to the rename's own target host.
    expect(mocks.chatCalls).toEqual([
      {
        chatId,
        title: "Renamed on the other host",
        hostId: OTHER_HOST_ID,
      },
    ]);
    // No overlay stamp: the local projection's row (bound to `HOST_ID`)
    // never shows the other host's in-flight title.
    expect(handle.store.getState().chats.byId[chatId]?.title).toBe(
      "Local projection chat",
    );
    unmount();
  });
});
