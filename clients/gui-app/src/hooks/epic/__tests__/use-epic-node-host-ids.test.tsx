/**
 * `useEpicNodeHostIds` - the open Epic's node records folded to the set of
 * hosts its GUI chats name.
 *
 * Driven through the REAL open-Epic store (`openStoreForTest`), mounted via
 * `<EpicSessionContext.Provider>` directly rather than the full
 * `<EpicSessionProvider>` - the same shape `use-chat-archive-support.test.ts`
 * uses. A GUI chat's host reaches `state.chats.byId[id].hostId` either
 * through its record row (`applyChatRecords` / `applyChatRecordDeltas`) or,
 * for a chat that predates `Chat.hostId`, through the doc snapshot itself
 * (`chat-records-union.test.ts`'s `docChatEntry` shape).
 */
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type {
  ChatRecordSummaryV18,
  ChatRecordWatermark,
} from "@traycer/protocol/host/epic/chat-records";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useEpicNodeHostIds } from "@/hooks/epic/use-epic-node-host-ids";

const EPIC_ID = "epic-node-host-ids-test";

/** One open handle per test, disposed in `afterEach` - never shared. */
let session: OpenedStoreForTest | null = null;

/** Opens a fresh lane-served session, with no chat listed. */
function openSession(): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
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
    factories: lanes.factories,
    // Explicit: `null` means this suite never writes.
    writeCommand: null,
  });
  lanes.serve(laneTask({ title: "Epic test", permissionRole: "editor" }));
  session = handle;
  return handle;
}

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  if (session === null) throw new Error("no session opened for this test");
  return createElement(
    EpicSessionContext.Provider,
    { value: session },
    props.children,
  );
}

type TestChatRecord = ChatRecordSummaryV18 & {
  readonly ownerEpoch: ChatRecordWatermark;
};

function chatRecord(overrides: Partial<TestChatRecord>): TestChatRecord {
  return {
    chatId: "chat-1",
    ownerUserId: "user-a",
    originHostId: "host-1",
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
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  session?.dispose();
  session = null;
  // The auth store is module-global; nothing in this suite signs in, but a
  // stray sign-in surviving from another suite in the same worker must not
  // leak into these ownerUserId-filtered reads.
  useAuthStore.getState().setSignedOut();
});

describe("useEpicNodeHostIds", () => {
  it("folds GUI chats to their union of hosts, deduplicated", () => {
    const handle = openSession();
    handle.store.getState().applyChatRecords(
      [
        chatRecord({ chatId: "c1", originHostId: "host-a" }),
        // Same host as the chat above - must not double-count.
        chatRecord({ chatId: "c2", originHostId: "host-a" }),
        chatRecord({ chatId: "c3", originHostId: "host-b" }),
      ],
      null,
    );

    const { result } = renderHook(() => useEpicNodeHostIds(), {
      wrapper: Wrapper,
    });
    expect([...result.current].sort()).toEqual(["host-a", "host-b"]);
  });

  it("contributes nothing for an Epic with no chats", () => {
    openSession();
    const { result } = renderHook(() => useEpicNodeHostIds(), {
      wrapper: Wrapper,
    });
    expect(result.current.size).toBe(0);
  });

  it("includes an archived chat's host", () => {
    const handle = openSession();
    handle.store.getState().applyChatRecords(
      [
        chatRecord({
          chatId: "archived-chat",
          originHostId: "host-archived-chat",
          archived: true,
          archivedAt: 5_000,
        }),
        chatRecord({
          chatId: "archived-chat-b",
          originHostId: "host-archived-other",
          archived: true,
          archivedAt: 5_000,
        }),
      ],
      null,
    );

    const { result } = renderHook(() => useEpicNodeHostIds(), {
      wrapper: Wrapper,
    });
    expect([...result.current].sort()).toEqual([
      "host-archived-chat",
      "host-archived-other",
    ]);
  });

  it("answers the empty set with no EpicSessionContext in scope, rather than throwing", () => {
    const { result } = renderHook(() => useEpicNodeHostIds());
    expect(result.current.size).toBe(0);
  });

  it("reacts to a node being added and removed, over the record push channel", () => {
    const handle = openSession();
    handle.store
      .getState()
      .applyChatRecords(
        [chatRecord({ chatId: "c1", originHostId: "host-a" })],
        null,
      );

    const { result } = renderHook(() => useEpicNodeHostIds(), {
      wrapper: Wrapper,
    });
    expect([...result.current]).toEqual(["host-a"]);

    act(() => {
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-node-host-ids-test",
          record: chatRecord({
            chatId: "c2",
            originHostId: "host-b",
            revision: 1,
          }),
        },
      ]);
    });
    expect([...result.current].sort()).toEqual(["host-a", "host-b"]);

    act(() => {
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "remove",
          epicId: "epic-node-host-ids-test",
          chatId: "c1",
          ownerUserId: "user-a",
          originHostId: "host-a",
          ownerEpoch: 0,
          reason: "deleted",
        },
      ]);
    });
    expect([...result.current]).toEqual(["host-b"]);
  });

  it("hands back the same Set instance across an update that does not change the host union", () => {
    const handle = openSession();
    handle.store.getState().applyChatRecords(
      [
        chatRecord({
          chatId: "c1",
          originHostId: "host-a",
          title: "Before",
          revision: 1,
        }),
      ],
      null,
    );

    const { result } = renderHook(() => useEpicNodeHostIds(), {
      wrapper: Wrapper,
    });
    const before = result.current;
    expect([...before]).toEqual(["host-a"]);

    // A rename on the SAME host - the union's content is unchanged, only an
    // unrelated field moved, so the returned Set must be the identical
    // object: a consumer keying a memo or an effect on this value must not
    // re-run for churn that never touched which hosts exist.
    act(() => {
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: "epic-node-host-ids-test",
          record: chatRecord({
            chatId: "c1",
            originHostId: "host-a",
            title: "After",
            revision: 2,
          }),
        },
      ]);
    });

    expect(result.current).toBe(before);
  });
});
