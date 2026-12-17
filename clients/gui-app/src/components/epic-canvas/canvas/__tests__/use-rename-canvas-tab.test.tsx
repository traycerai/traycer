/**
 * Viewport-parity twin of `use-switcher-rename.test.tsx`: the wide-viewport
 * (desktop) tab-strip rename must stamp + retire the same optimistic overlay
 * as the mobile switcher does, so a resize never changes what feedback a
 * rename gets. See the module doc on `use-rename-canvas-tab.ts`.
 *
 * Mocks ONLY the network layer (the chat and artifact rename mutation hooks);
 * `useMaybeOpenEpicHandle` is backed by a REAL `createOpenEpicStore` session and
 * `useEpicCanvasStore` is the real Zustand canvas store.
 *
 * Call sites use `void mutateAsync(vars).then(landed, failed)`, and
 * `retirePendingMutation` takes a required `outcome` argument. Mocks below
 * expose `mutateAsync` returning a controllable Promise instead of a
 * synchronous `mutate`.
 */
import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { createArtifactInDocForTests } from "@/stores/epics/open-epic/__tests__/projection-helpers-test-shims";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { dispatchEpicWriteCommand } from "@/stores/epics/open-epic/runtime/epic-write-command-dispatch";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  listedChatRecord,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { readWriteFieldBusy } from "@/hooks/epic/use-write-field-busy";
import { mountWriteGateFleet } from "@/lib/host/test-support/write-gate-fleet";
import { useInlineRename } from "@/hooks/ui/use-inline-rename";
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
import type { ChatRecordSummaryV17 } from "@traycer/protocol/host/epic/chat-records";
import type {
  EpicArtifactRef,
  EpicTerminalRef,
} from "@/stores/epics/canvas/types";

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

import { useRenameCanvasTab } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";

const EPIC_ID = "epic-1";
const VIEW_TAB_ID = "tab-1";
const HOST_ID = "host-1";
/** A same-id clone's host, distinct from the session's own `HOST_ID`. */
const OTHER_HOST_ID = "host-2";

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

/** The records lane of the session `newSession` last opened. */
let lanes: LaneSessionDriver | null = null;
let rowSeq = 0;
const artifactRevisions = new Map<string, number>();

function newSession(): OpenedStoreForTest {
  const driver = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic test",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  lanes = driver;
  artifactRevisions.clear();
  // The write command is dispatched on MAIN now - the queue is worker-side and
  // the requester is the session's, so `main/write-command` crosses between
  // them. The mock requester still drives the REAL dispatcher rather than a
  // hand-rolled stub, so this suite keeps exercising the production mapping
  // from intent to `epic.*` RPC.
  const requester = buildCommandRequester();
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: driver.factories,
    writeCommand: (commandId, intent) =>
      dispatchEpicWriteCommand(
        {
          epicId: EPIC_ID,
          requester: () => requester,
          owner: AUTHENTICATED_USER_FIXTURE_ID,
        },
        commandId,
        intent,
      ),
  });
  driver.serve(laneTask({ title: "Epic test", permissionRole: "editor" }));
  return handle;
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
  const requester = buildCommandRequester();
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand: (commandId, intent) =>
      dispatchEpicWriteCommand(
        {
          epicId: EPIC_ID,
          requester: () => requester,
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

function laneSession(): LaneSessionDriver {
  if (lanes === null) throw new Error("no session is open");
  return lanes;
}

/** A spec row the records lane serves, titled "New spec". */
async function addSpec(handle: OpenedStoreForTest): Promise<string> {
  const id = `spec-${++rowSeq}`;
  artifactRevisions.set(id, 1);
  act(() => {
    laneSession().deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactUpserts: [
        laneArtifactRecord({
          id,
          kind: "spec",
          title: "New spec",
          parentId: null,
          revision: 1,
        }),
      ],
    });
  });
  await act(async () => handle.flush());
  return id;
}

/** The records lane's echo of a rename: the row again, titled `title`, one revision on. */
async function echoTitle(
  handle: OpenedStoreForTest,
  id: string,
  title: string,
): Promise<void> {
  const revision = (artifactRevisions.get(id) ?? 1) + 1;
  artifactRevisions.set(id, revision);
  await act(async () => {
    laneSession().deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactUpserts: [
        laneArtifactRecord({
          id,
          kind: "spec",
          title,
          parentId: null,
          revision,
        }),
      ],
    });
    await handle.flush();
  });
}

/** A chat the record list lists, bound to `HOST_ID`. */
async function addChat(handle: OpenedStoreForTest): Promise<string> {
  const chatId = `chat-${++rowSeq}`;
  act(() => {
    handle.store.getState().applyChatRecords(
      [
        listedChatRecord({
          chatId,
          title: "A chat",
          parentChatId: null,
          ownerUserId: "user-a",
          originHostId: HOST_ID,
          docResident: true,
        }),
      ],
      null,
    );
  });
  await act(async () => handle.flush());
  return chatId;
}

/** A REGISTRY chat row, bound to `HOST_ID` unless overridden. */
function chatRecord(
  overrides: Partial<ChatRecordSummaryV17>,
): ChatRecordSummaryV17 {
  return {
    chatId: "chat-1",
    ownerUserId: "user-a",
    originHostId: HOST_ID,
    title: "A chat",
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
    ...overrides,
  };
}

function artifactTile(id: string): EpicArtifactRef {
  return {
    id,
    instanceId: "inst-1",
    type: "spec",
    name: "Spec",
    hostId: HOST_ID,
  };
}

function chatTile(id: string): EpicArtifactRef {
  return {
    id,
    instanceId: "inst-2",
    type: "chat",
    name: "Chat",
    hostId: HOST_ID,
  };
}

function terminalTile(id: string): EpicTerminalRef {
  return {
    id,
    instanceId: "inst-4",
    type: "terminal",
    name: "Terminal",
    hostId: HOST_ID,
    titleSource: "default",
    cwd: "/repo",
  };
}

describe("useRenameCanvasTab", () => {
  afterEach(() => {
    mocks.chatCalls = [];
    mocks.artifactCalls = [];
    mocks.pendingSettles = [];
    mocks.settleAs = "success";
    mocks.handle.current?.dispose();
    mocks.handle.current = null;
  });

  it("stamps a trimmed optimistic rename before the RPC fires, and marks it landed (not deleted) once the RPC settles OK", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = await addSpec(handle);
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "  Trimmed title  ");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });

    // The mutation call carries the hook's own TRIMMED title.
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
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "  Trimmed title  ");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });

    // The mutation call carries the hook's own TRIMMED title.
    expect(mocks.artifactCalls).toEqual([
      { artifactId: id, title: "Trimmed title" },
    ]);
    // Optimistic value is visible BEFORE the RPC has settled.
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Trimmed title",
    );
    const rawArtifactsMap = handle.doc.getMap("epic").get("artifacts");
    if (!(rawArtifactsMap instanceof Y.Map)) throw new Error("expected map");
    const artifactsMap: Y.Map<unknown> = rawArtifactsMap;
    const rawEntry = artifactsMap.get(id);
    if (!(rawEntry instanceof Y.Map)) throw new Error("expected entry");
    const entry: Y.Map<unknown> = rawEntry;
    // No doc write at any point - only the in-memory overlay changed.
    expect(entry.get("title")).toBe("New spec");

    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });

    // A "landed" retire is NOT a deletion (item 8 of the contract): the
    // entry survives until the doc visibly echoes the ack, so the row keeps
    // showing the optimistic value here. If the hook wired success to
    // `retirePendingMutation(id, "failed")` instead of `"landed"` by
    // mistake, this would immediately revert to "New spec" and fail.
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Trimmed title",
    );
    unmount();
  });

  it("retires the pending mutation on a FAILED settle too", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    mocks.settleAs = "error";
    const id = await addSpec(handle);
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "Failed rename");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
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
    const id = await addSpec(handle);
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "Unmount-race rename");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });
    expect(handle.store.getState().artifacts.byId[id].title).toBe(
      "Unmount-race rename",
    );

    unmount();

    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });

    expect(handle.store.getState().artifacts.byId[id].title).toBe("New spec");
  });

  it("keeps an open editor's draft when another canvas rename is saving", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    mocks.settleAs = "error";
    const id = await addSpec(handle);
    function RenameEditor() {
      const rename = useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID);
      const editor = useInlineRename({
        value: "New spec",
        canEdit: true,
        isBlocked: () => readWriteFieldBusy(handle, "rename", id),
        onCommit: (value) => rename(artifactTile(id), value),
      });
      return (
        <>
          <button type="button" onClick={editor.startEditing}>
            Edit title
          </button>
          <button
            type="button"
            onClick={() => rename(artifactTile(id), "First")}
          >
            Save from another tab
          </button>
          {editor.isEditing ? (
            <input aria-label="Title" {...editor.inputProps} />
          ) : null}
        </>
      );
    }
    const screen = render(<RenameEditor />);

    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    const input = screen.getByRole("textbox", {
      name: "Title",
    });
    if (!(input instanceof HTMLInputElement)) throw new Error("expected input");
    fireEvent.change(input, { target: { value: "Second" } });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Save from another tab" }),
      );
      await handle.flush();
    });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByRole("textbox", { name: "Title" })).toBe(input);
    expect(input.value).toBe("Second");
    expect(handle.store.getState().artifacts.byId[id].title).toBe("First");
    expect(mocks.artifactCalls).toEqual([{ artifactId: id, title: "First" }]);

    await act(async () => {
      mocks.pendingSettles[0]?.();
      await handle.flush();
    });
    expect(handle.store.getState().artifacts.byId[id].title).toBe("New spec");
    expect(screen.getByRole("textbox", { name: "Title" })).toBe(input);
    expect(input.value).toBe("Second");
    expect(mocks.artifactCalls).toEqual([{ artifactId: id, title: "First" }]);
  });

  it("routes a chat tab rename through beginRenameMutation and the chat mutation", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const chatId = await addChat(handle);
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(chatTile(chatId), "New chat name");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });

    expect(mocks.chatCalls).toEqual([
      { chatId, title: "New chat name", hostId: HOST_ID },
    ]);
    expect(mocks.artifactCalls).toEqual([]);
    unmount();
  });

  async function commitChatRename(handle: OpenedStoreForTest): Promise<string> {
    const chatId = await addChat(handle);
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );
    await act(async () => {
      result.current(chatTile(chatId), "New chat name");
      await handle.flush();
    });
    await act(async () => {
      await handle.flush();
    });
    unmount();
    return chatId;
  }

  it("sends no chat rename on Traycer cloud when the tab's computer is off", async () => {
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: { [HOST_ID]: "offline" },
    });
    const handle = newSession();
    mocks.handle.current = handle;

    await commitChatRename(handle);

    expect(mocks.chatCalls).toEqual([]);
  });

  it("sends a chat rename on Traycer cloud to a team computer that is up and not dialed", async () => {
    mountWriteGateFleet({
      servedBy: "cloud",
      computers: {},
      teamComputers: { [HOST_ID]: "connecting" },
    });
    const handle = newSession();
    mocks.handle.current = handle;

    const chatId = await commitChatRename(handle);

    expect(mocks.chatCalls).toEqual([
      { chatId, title: "New chat name", hostId: HOST_ID },
    ]);
  });

  // Projection A: the local session's OWN registry row for this chat id,
  // bound to `HOST_ID`. Tile B: a canvas tile for the SAME chat id, bound to
  // a DIFFERENT host (`OTHER_HOST_ID`) - a same-id clone. `matchesProjection`
  // is false for every rename of tile B, so the optimistic overlay is never
  // stamped for it (there is no local row on `OTHER_HOST_ID` to overlay) and
  // projection A's own row must stay untouched throughout. With no overlay
  // stamp to order settlement by, correctness for two in-flight B renames
  // falls to the per-(epic,host,id) `snapshotRenames` token map: only the
  // LATEST-SUBMITTED rename may write the persisted tab snapshot, even when
  // an earlier submission settles after it.
  it("a cross-host same-id tile (B) never touches the local projection (A), and the snapshot keeps the LATEST-SUBMITTED B rename even when it settles AFTER an earlier one", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const chatId = "chat-cross-host";
    handle.store
      .getState()
      .applyChatRecords(
        [chatRecord({ chatId, originHostId: HOST_ID, title: "Projection A" })],
        null,
      );
    await handle.flush();
    expect(handle.store.getState().chats.byId[chatId]?.title).toBe(
      "Projection A",
    );
    const renameArtifactInTabSpy = vi.spyOn(
      useEpicCanvasStore.getState(),
      "renameArtifactInTab",
    );
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );
    const crossHostTile: EpicArtifactRef = {
      id: chatId,
      instanceId: "inst-cross-host",
      type: "chat",
      name: "Chat (other host)",
      hostId: OTHER_HOST_ID,
    };

    // Both renames are submitted back-to-back. Neither takes the
    // `beginRenameMutation` branch (no `await` on that path when the
    // projection does not match), so both `mutateAsync` calls fire
    // synchronously within this `act`.
    act(() => {
      result.current(crossHostTile, "First");
      result.current(crossHostTile, "Second");
    });

    expect(mocks.chatCalls).toEqual([
      { chatId, title: "First", hostId: OTHER_HOST_ID },
      { chatId, title: "Second", hostId: OTHER_HOST_ID },
    ]);
    // No overlay stamp ever touched projection A's own row.
    expect(handle.store.getState().chats.byId[chatId]?.title).toBe(
      "Projection A",
    );

    // Resolve the SECOND (latest-submitted) rename first.
    await act(async () => {
      mocks.pendingSettles[1]?.();
      await flushMicrotasks();
    });
    expect(renameArtifactInTabSpy).toHaveBeenCalledExactlyOnceWith(
      VIEW_TAB_ID,
      chatId,
      "Second",
      OTHER_HOST_ID,
    );

    // Then the FIRST (stale) submission resolves - it must not overwrite the
    // snapshot with the older title, since "Second" was submitted after it.
    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });
    expect(renameArtifactInTabSpy).toHaveBeenCalledTimes(1);

    // Projection A was never touched by either B rename, throughout.
    expect(handle.store.getState().chats.byId[chatId]?.title).toBe(
      "Projection A",
    );

    renameArtifactInTabSpy.mockRestore();
    unmount();
  });

  it("a raw terminal tab is a no-op: no overlay stamp, no RPC", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(terminalTile("session-1"), "New terminal name");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });

    expect(mocks.artifactCalls).toEqual([]);
    expect(mocks.chatCalls).toEqual([]);
    unmount();
  });

  it("calls renameArtifactInTab (the persisted tab snapshot) only on the RPC's SUCCESS arm - not before settle, not on failure", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = await addSpec(handle);
    const renameArtifactInTabSpy = vi.spyOn(
      useEpicCanvasStore.getState(),
      "renameArtifactInTab",
    );
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "New spec title");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });
    // Not called before the mutateAsync promise settles - the overlay is the
    // live feedback, this is the persisted fallback.
    expect(renameArtifactInTabSpy).not.toHaveBeenCalled();

    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });
    expect(renameArtifactInTabSpy).toHaveBeenCalledWith(
      VIEW_TAB_ID,
      id,
      "New spec title",
      null,
    );

    renameArtifactInTabSpy.mockClear();
    mocks.settleAs = "error";
    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "Rejected title");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });
    await act(async () => {
      mocks.pendingSettles[1]?.();
      await flushMicrotasks();
    });
    // A failed RPC never writes the persisted snapshot - it has no rollback
    // path, so writing it speculatively would strand a rejected title.
    expect(renameArtifactInTabSpy).not.toHaveBeenCalled();

    renameArtifactInTabSpy.mockRestore();
    unmount();
  });

  it("admits only the first of two canvas renames in the same turn", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = await addSpec(handle);
    const renameArtifactInTabSpy = vi.spyOn(
      useEpicCanvasStore.getState(),
      "renameArtifactInTab",
    );
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );
    try {
      await act(async () => {
        result.current(artifactTile(id), "B");
        result.current(artifactTile(id), "C");
        await handle.flush();
      });
      expect(mocks.artifactCalls).toEqual([{ artifactId: id, title: "B" }]);

      await act(async () => {
        mocks.pendingSettles[0]?.();
        await handle.flush();
      });
      expect(mocks.artifactCalls).toHaveLength(1);
      expect(renameArtifactInTabSpy).toHaveBeenCalledExactlyOnceWith(
        VIEW_TAB_ID,
        id,
        "B",
        null,
      );
    } finally {
      renameArtifactInTabSpy.mockRestore();
      unmount();
    }
  });

  it("shares the title gate between two mounted instances of the same artifact", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = await addSpec(handle);
    const first = renderHook(() => useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID));
    const second = renderHook(() => useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID));

    try {
      await act(async () => {
        first.result.current(artifactTile(id), "First title");
        await handle.flush();
        second.result.current(artifactTile(id), "Second title");
        await handle.flush();
      });

      const firstCommand = handle.store
        .getState()
        .writeCommands.find(
          (command) =>
            command.state === "pending" &&
            command.intent.kind === "rename-artifact" &&
            command.intent.artifactId === id,
        );
      if (firstCommand === undefined)
        throw new Error("expected the first artifact rename command");
      const terminal = handle.store
        .getState()
        .waitForWriteCommand(firstCommand.commandId);
      await waitFor(() => {
        expect(readWriteFieldBusy(handle, "rename", id)).toBe(true);
        expect(handle.store.getState().artifacts.byId[id]?.title).toBe(
          "First title",
        );
      });

      await act(async () => {
        mocks.pendingSettles[0]?.();
        await handle.flush();
      });
      await expect(terminal).resolves.toMatchObject({ state: "committed" });
      await waitFor(() => {
        expect(readWriteFieldBusy(handle, "rename", id)).toBe(true);
        expect(handle.store.getState().artifacts.byId[id]?.title).toBe(
          "First title",
        );
      });
      expect(mocks.artifactCalls).toHaveLength(1);
    } finally {
      first.unmount();
      second.unmount();
    }
  });

  it("a refused canvas rename allows a new gesture once its stamp retires", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = await addSpec(handle);
    const renameArtifactInTabSpy = vi.spyOn(
      useEpicCanvasStore.getState(),
      "renameArtifactInTab",
    );
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );
    try {
      mocks.settleAs = "error";
      await act(async () => {
        result.current(artifactTile(id), "B");
        await handle.flush();
      });
      await act(async () => {
        result.current(artifactTile(id), "C");
        await handle.flush();
        mocks.pendingSettles[0]?.();
        await handle.flush();
      });
      expect(renameArtifactInTabSpy).not.toHaveBeenCalled();
      expect(mocks.artifactCalls).toEqual([{ artifactId: id, title: "B" }]);

      mocks.settleAs = "success";
      await act(async () => {
        result.current(artifactTile(id), "C");
        await handle.flush();
        mocks.pendingSettles[1]?.();
        await handle.flush();
      });
      expect(mocks.artifactCalls).toEqual([
        { artifactId: id, title: "B" },
        { artifactId: id, title: "C" },
      ]);
      expect(renameArtifactInTabSpy).toHaveBeenCalledExactlyOnceWith(
        VIEW_TAB_ID,
        id,
        "C",
        null,
      );
      expect(handle.store.getState().artifacts.byId[id].title).toBe("C");
    } finally {
      renameArtifactInTabSpy.mockRestore();
      unmount();
    }
  });

  it("two SEQUENTIAL (non-overlapping) renames of one node both write - the guard must not suppress an ordinary, non-racing rename", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = await addSpec(handle);
    const renameArtifactInTabSpy = vi.spyOn(
      useEpicCanvasStore.getState(),
      "renameArtifactInTab",
    );
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "B");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });
    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });
    expect(renameArtifactInTabSpy).toHaveBeenCalledTimes(1);
    expect(renameArtifactInTabSpy).toHaveBeenNthCalledWith(
      1,
      VIEW_TAB_ID,
      id,
      "B",
      null,
    );

    await echoTitle(handle, id, "B");

    // The later gesture follows the authoritative echo that clears the stamp.
    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "C");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });
    await act(async () => {
      mocks.pendingSettles[1]?.();
      await flushMicrotasks();
    });
    expect(renameArtifactInTabSpy).toHaveBeenCalledTimes(2);
    expect(renameArtifactInTabSpy).toHaveBeenNthCalledWith(
      2,
      VIEW_TAB_ID,
      id,
      "C",
      null,
    );

    renameArtifactInTabSpy.mockRestore();
    unmount();
  });

  it("keeps a matching artifact echo pending until the unary succeeds before writing its snapshot", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = await addSpec(handle);
    const renameArtifactInTabSpy = vi.spyOn(
      useEpicCanvasStore.getState(),
      "renameArtifactInTab",
    );
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );
    try {
      // The commit is a round trip through the worker's queue and bridge.
      await act(async () => {
        result.current(artifactTile(id), "B");
        await handle.flush();
      });
      await act(async () => {
        await handle.flush();
      });
      await echoTitle(handle, id, "B");
      const pendingCommand = handle.store
        .getState()
        .writeCommands.find(
          (command) =>
            command.state === "pending" &&
            command.intent.kind === "rename-artifact" &&
            command.intent.artifactId === id,
        );
      if (pendingCommand === undefined) {
        throw new Error("expected a pending rename-artifact write command");
      }
      expect(pendingCommand.delivery).toBe("sending");
      expect(renameArtifactInTabSpy).not.toHaveBeenCalled();

      await act(async () => {
        mocks.pendingSettles[0]?.();
        await flushMicrotasks();
      });
      await act(async () => {
        await handle.flush();
        await flushMicrotasks();
      });
      expect(renameArtifactInTabSpy).toHaveBeenCalledTimes(1);
      expect(renameArtifactInTabSpy).toHaveBeenCalledWith(
        VIEW_TAB_ID,
        id,
        "B",
        null,
      );
    } finally {
      renameArtifactInTabSpy.mockRestore();
      unmount();
    }
  });

  it("keeps an answer-first rename busy until its echo is swept, then admits the next gesture", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = await addSpec(handle);
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );
    try {
      await act(async () => {
        result.current(artifactTile(id), "First title");
        await handle.flush();
      });
      await act(async () => handle.flush());

      const firstCommand = handle.store
        .getState()
        .writeCommands.find(
          (command) =>
            command.state === "pending" &&
            command.intent.kind === "rename-artifact" &&
            command.intent.artifactId === id,
        );
      if (firstCommand === undefined)
        throw new Error("expected the first artifact rename command");
      const firstTerminal = handle.store
        .getState()
        .waitForWriteCommand(firstCommand.commandId);

      await act(async () => {
        mocks.pendingSettles[0]?.();
        await handle.flush();
      });
      await expect(firstTerminal).resolves.toMatchObject({
        state: "committed",
      });
      await waitFor(() => {
        expect(readWriteFieldBusy(handle, "rename", id)).toBe(true);
        expect(handle.store.getState().artifacts.byId[id]?.title).toBe(
          "First title",
        );
      });

      await act(async () => {
        result.current(artifactTile(id), "Second title");
        await handle.flush();
      });
      expect(mocks.artifactCalls).toHaveLength(1);

      await echoTitle(handle, id, "First title");
      await waitFor(() => {
        expect(readWriteFieldBusy(handle, "rename", id)).toBe(false);
        expect(handle.store.getState().artifacts.byId[id]?.title).toBe(
          "First title",
        );
      });

      await act(async () => {
        result.current(artifactTile(id), "Second title");
        await handle.flush();
      });
      await waitFor(() => {
        expect(
          handle.store
            .getState()
            .writeCommands.find(
              (candidate) =>
                candidate.intent.kind === "rename-artifact" &&
                candidate.intent.artifactId === id &&
                candidate.intent.title === "Second title",
            ),
        ).toBeDefined();
      });
      const secondCommand = handle.store
        .getState()
        .writeCommands.find(
          (candidate) =>
            candidate.intent.kind === "rename-artifact" &&
            candidate.intent.artifactId === id &&
            candidate.intent.title === "Second title",
        );
      if (secondCommand === undefined)
        throw new Error("expected the second artifact rename command");
      const secondTerminal = handle.store
        .getState()
        .waitForWriteCommand(secondCommand.commandId);
      await act(async () => {
        mocks.pendingSettles[1]?.();
        await handle.flush();
      });
      await expect(secondTerminal).resolves.toMatchObject({
        state: "committed",
      });
      await waitFor(() => {
        expect(readWriteFieldBusy(handle, "rename", id)).toBe(true);
        expect(handle.store.getState().artifacts.byId[id]?.title).toBe(
          "Second title",
        );
      });
      expect(mocks.artifactCalls).toHaveLength(2);
      expect(mocks.artifactCalls).toEqual([
        { artifactId: id, title: "First title" },
        { artifactId: id, title: "Second title" },
      ]);
    } finally {
      unmount();
    }
  });

  it("a PEER's different-titled write kills the chain and must NOT persist our title over theirs", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    const id = await addSpec(handle);
    const renameArtifactInTabSpy = vi.spyOn(
      useEpicCanvasStore.getState(),
      "renameArtifactInTab",
    );
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "B");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });
    const pendingCommand = handle.store
      .getState()
      .writeCommands.find(
        (command) =>
          command.state === "pending" &&
          command.intent.kind === "rename-artifact" &&
          command.intent.artifactId === id,
      );
    if (pendingCommand === undefined) {
      throw new Error("expected a pending rename-artifact write command");
    }
    const requestId = pendingCommand.commandId;

    // A PEER's write lands before our own RPC settles - a different title,
    // so this is unambiguously not our echo. The dead sweep still kills the
    // chain the same way it does for our own echo (the resolution alone
    // cannot tell the two apart), but the row now carries the peer's title,
    // not ours.
    await echoTitle(handle, id, "Peer title");

    // Confirms the chain actually died: nothing left to retire.
    //
    // AWAITED: `retirePendingMutation` is a bridge round trip now, so the bare
    // call is a `Promise` - and a promise is not `false`, which is exactly what
    // this read asserts. Left unawaited the assertion compares a Promise to
    // `false` and can only fail.
    expect(
      await handle.store.getState().retirePendingMutation(requestId, "landed"),
    ).toBe(false);

    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });
    // The row now says "Peer title" but we sent "B" - the failure arm's own
    // read of `artifacts.byId[id].title` disagrees with the trimmed title we
    // asked for, so it must refuse to persist a snapshot that would silently
    // overwrite a remote user's edit the moment a cold render reads it back.
    expect(renameArtifactInTabSpy).not.toHaveBeenCalled();

    renameArtifactInTabSpy.mockRestore();
    unmount();
  });

  it("a REJECTED rename must not write the persisted snapshot - the failure arm's read depends on the overlay stamp being retired BEFORE it runs", async () => {
    const handle = newSession();
    mocks.handle.current = handle;
    // The fake commandRequester's handler rejects with a plain Error, which
    // `MockHostMessenger.request` re-wraps as a `HostRpcError` before it ever
    // reaches the write-command sender - the same shape a real host RPC
    // failure takes, and what `classifyEpicWriteCommandFailure` classifies as
    // "rejected" (its final, unconditional fallback arm).
    mocks.settleAs = "error";
    const id = await addSpec(handle);
    const renameArtifactInTabSpy = vi.spyOn(
      useEpicCanvasStore.getState(),
      "renameArtifactInTab",
    );
    const { result, unmount } = renderHook(() =>
      useRenameCanvasTab(EPIC_ID, VIEW_TAB_ID),
    );

    // The commit is a ROUND TRIP now: the overlay stamp is minted by the
    // worker's queue and the write's verdict comes back over the
    // bridge. Asserting straight after the call reads state still in
    // flight.
    await act(async () => {
      // NOT awaited: the hook's callback is DECLARED void-returning, so
      // awaiting it is awaiting a non-promise. The work it starts is
      // driven by the pipe below instead.
      result.current(artifactTile(id), "B");
      await handle.flush();
    });
    // The write command travels store -> worker queue ->
    // `main/write-command` -> the dispatcher, so the RPC lands a few
    // hops after the commit resolves.
    await act(async () => {
      await handle.flush();
    });
    // The REAL overlay store genuinely holds our optimistic title before the
    // RPC settles - proof this exercises the retirement ordering the failure
    // arm depends on, not a fixture that never populated the overlay.
    expect(handle.store.getState().artifacts.byId[id].title).toBe("B");

    await act(async () => {
      mocks.pendingSettles[0]?.();
      await flushMicrotasks();
    });

    // The stamp is retired (rolled back, deleted from the overlay) BEFORE
    // the failure arm's microtask reads `artifacts.byId[id].title` - so it
    // reads the pre-rename baseline, not "B", and the equality check against
    // our own trimmed title correctly fails. Were the retirement ever
    // deferred past this read, the failure arm would read back its OWN
    // optimistic "B" and persist a title the host explicitly rejected.
    expect(handle.store.getState().artifacts.byId[id].title).toBe("New spec");
    expect(renameArtifactInTabSpy).not.toHaveBeenCalled();

    renameArtifactInTabSpy.mockRestore();
    unmount();
  });
});
