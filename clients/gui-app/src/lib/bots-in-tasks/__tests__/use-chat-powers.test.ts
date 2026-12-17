import { createElement, type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
  releaseOpenEpicSession,
} from "@/lib/registries/epic-session-registry";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import {
  clearNewTaskBots,
  isNewTaskBotPending,
  noteNewTaskBot,
} from "@/lib/bots-in-tasks/new-task-bot";
import {
  chatPowersIn,
  readChatPowers,
  statedKindOn,
  useChatPowers,
  useChatRowPowers,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

/** What the host directory holds and this app's own version; a case sets them. */
const world = vi.hoisted(() => ({
  versions: new Map<string, string | null>(),
  appVersion: "2.0.0" as string | null,
}));

vi.mock("@/lib/app-version", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-version")>()),
  getClientAppVersion: (): string | null => world.appVersion,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null): HostDirectoryEntry | null =>
    hostId !== null && world.versions.has(hostId)
      ? {
          hostId,
          label: "Ada's Mac",
          kind: "local",
          websocketUrl: "ws://127.0.0.1:1/rpc",
          version: world.versions.get(hostId) ?? null,
          transportDialability: "dialable",
        }
      : null,
}));

const LANE_HOST = "host-a";
const OWNER = "owner-1";
const CHAT = "chat-1";

/** The task holds the lane host's chat `CHAT` in its slot, named set aside. */
const STATE = {
  epicId: "epic-powers",
  chats: {
    allIds: [CHAT],
    byId: {
      [CHAT]: chatProjection(CHAT, { hostId: LANE_HOST, userId: OWNER }),
    },
  },
  chatMigration: {
    generation: "generation-1",
    seq: 1,
    result: {
      runId: 1,
      quiet: false,
      outcome: "done",
      reason: null,
      kindlessAreUpdating: false,
      exemptChatIds: [],
      uncheckedChatIds: [],
      setAsideChatIds: [{ ownerUserId: OWNER, chatId: CHAT }],
      counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
    },
    lastFinished: null,
  },
} as const;

const NONE = {
  createdHere: false,
  hostRunsOlder: false,
  laneHostRunsOlder: false,
};

describe("chatPowersIn", () => {
  it("gives a chat read on another host neither the kind nor the reason of the same id's chat the task holds", () => {
    expect(
      chatPowersIn(STATE, { chatId: CHAT, hostId: "host-b" }, LANE_HOST, NONE),
    ).toBe("unknown");
    expect(
      chatPowersIn(STATE, { chatId: CHAT, hostId: LANE_HOST }, LANE_HOST, NONE),
    ).toBe("set-aside");
  });

  it("does not apply a same-id set-aside result to a different owner on the lane host", () => {
    const differentOwner = {
      ...STATE,
      chats: {
        allIds: [CHAT],
        byId: {
          [CHAT]: chatProjection(CHAT, {
            hostId: LANE_HOST,
            userId: "owner-2",
            chatKind: "agent",
          }),
        },
      },
    };

    expect(
      chatPowersIn(
        differentOwner,
        { chatId: CHAT, hostId: LANE_HOST },
        LANE_HOST,
        NONE,
      ),
    ).toBe("full");
  });

  it("sets aside the lane host's chat the result names while the task holds no row of it, or another host's chat of the same id", () => {
    const withoutRow = { ...STATE, chats: { allIds: [], byId: {} } };
    const otherHostsRow = {
      ...STATE,
      chats: {
        allIds: [CHAT],
        byId: {
          [CHAT]: chatProjection(CHAT, { hostId: "host-b", userId: "owner-2" }),
        },
      },
    };

    expect(
      chatPowersIn(
        withoutRow,
        { chatId: CHAT, hostId: LANE_HOST },
        LANE_HOST,
        NONE,
      ),
    ).toBe("set-aside");
    expect(
      chatPowersIn(
        otherHostsRow,
        { chatId: CHAT, hostId: LANE_HOST },
        LANE_HOST,
        NONE,
      ),
    ).toBe("set-aside");
    expect(
      chatPowersIn(
        otherHostsRow,
        { chatId: CHAT, hostId: "host-b" },
        LANE_HOST,
        NONE,
      ),
    ).toBe("unknown");
  });

  it.each([
    [
      "the lane host and opened owner",
      { hostId: LANE_HOST, ownerUserId: OWNER, laneHostId: LANE_HOST },
      { powers: "full", statedKind: "bot" },
    ],
    [
      "a namesake on another host",
      { hostId: "host-b", ownerUserId: OWNER, laneHostId: LANE_HOST },
      { powers: "unknown", statedKind: null },
    ],
    [
      "a namesake for another owner",
      { hostId: LANE_HOST, ownerUserId: "other-owner", laneHostId: LANE_HOST },
      { powers: "unknown", statedKind: null },
    ],
    [
      "a task session with no known host",
      { hostId: LANE_HOST, ownerUserId: OWNER, laneHostId: null },
      { powers: "unknown", statedKind: null },
    ],
  ] as const)(
    "qualifies a hostless chat by its task session for %s",
    (
      _scenario,
      { hostId, ownerUserId, laneHostId },
      { powers, statedKind },
    ) => {
      const carried = {
        ...STATE,
        chats: {
          allIds: [CHAT],
          byId: {
            [CHAT]: chatProjection(CHAT, {
              hostId: null,
              userId: OWNER,
              chatKind: "bot",
            }),
          },
        },
        chatMigration: { ...STATE.chatMigration, result: null },
      };
      const chat = { chatId: CHAT, hostId, ownerUserId };

      expect(chatPowersIn(carried, chat, laneHostId, NONE)).toBe(powers);
      expect(statedKindOn(carried, chat, laneHostId)).toBe(statedKind);
    },
  );
});

describe("statedKindOn", () => {
  it("reads an exempt entry's kind only for the lane host's chat whose row states none", () => {
    const exemptAgent = {
      ...STATE,
      chatMigration: {
        ...STATE.chatMigration,
        result: {
          ...STATE.chatMigration.result,
          setAsideChatIds: [],
          exemptChatIds: [
            { ownerUserId: OWNER, chatId: CHAT, kind: "agent" as const },
          ],
        },
      },
    };

    expect(
      statedKindOn(exemptAgent, { chatId: CHAT, hostId: LANE_HOST }, LANE_HOST),
    ).toBe("agent");
    expect(
      statedKindOn(exemptAgent, { chatId: CHAT, hostId: "host-b" }, LANE_HOST),
    ).toBeNull();
  });
});

describe("useChatPowers with no task open", () => {
  afterEach(() => {
    forgetChatCreatedHere(CHAT);
  });

  it("is unknown, since nothing says the chat is open", () => {
    const { result } = renderHook(() => useChatPowers(CHAT, LANE_HOST));

    expect(result.current).toBe("unknown");
  });

  it("is open for a chat this window made", () => {
    noteChatCreatedHere(CHAT);

    const { result } = renderHook(() => useChatPowers(CHAT, LANE_HOST));

    expect(result.current).toBe("full");
  });
});

describe("useChatPowers in an open task before the chat record arrives", () => {
  const EPIC_ID = "epic-unlisted-powers";
  const OTHER_EPIC_ID = "epic-unlisted-other";
  function inTask(epicId: string) {
    return function Wrapper(props: {
      readonly children: ReactNode;
    }): ReactNode {
      return createElement(
        EpicSessionContext,
        { value: __getOpenEpicRegistryForTests().peek(epicId) },
        props.children,
      );
    };
  }

  beforeEach(() => {
    warmEpic(EPIC_ID, []);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, LANE_HOST);
  });

  afterEach(() => {
    forgetChatCreatedHere(CHAT);
    clearNewTaskBots();
    coolAllEpics();
  });

  it("scopes full powers to (host, task, chat) in both hook and synchronous dispatch readers", () => {
    noteNewTaskBot(LANE_HOST, EPIC_ID, CHAT);
    warmEpic(OTHER_EPIC_ID, []);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    const otherHandle = __getOpenEpicRegistryForTests().peek(OTHER_EPIC_ID);
    if (handle === null || otherHandle === null) {
      throw new Error("expected warm epic handles");
    }
    handleHostIds.set(otherHandle, LANE_HOST);

    expect(
      renderHook(() => useChatPowers(CHAT, LANE_HOST), {
        wrapper: inTask(EPIC_ID),
      }).result.current,
    ).toBe("full");
    expect(readChatPowers(handle, CHAT, LANE_HOST)).toBe("full");

    expect(
      renderHook(() => useChatPowers(CHAT, "host-b"), {
        wrapper: inTask(EPIC_ID),
      }).result.current,
    ).toBe("unknown");
    expect(readChatPowers(handle, CHAT, "host-b")).toBe("unknown");

    expect(
      renderHook(() => useChatPowers(CHAT, LANE_HOST), {
        wrapper: inTask(OTHER_EPIC_ID),
      }).result.current,
    ).toBe("unknown");
    expect(readChatPowers(otherHandle, CHAT, LANE_HOST)).toBe("unknown");
  });

  it("stays unknown for a chat with no record that was not created here", () => {
    const { result } = renderHook(() => useChatPowers(CHAT, LANE_HOST), {
      wrapper: inTask(EPIC_ID),
    });

    expect(result.current).toBe("unknown");
  });

  it("retires the marker when a record arrives with no mounted reader, so removing the row or landing kindless never restores full", () => {
    const baseRecord = {
      chatId: CHAT,
      ownerUserId: OWNER,
      originHostId: LANE_HOST,
      title: "First chat",
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility: "private" as const,
      origin: "own" as const,
      docResident: false,
      head: null,
      evicted: false,
      pendingMove: false,
    };
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: OWNER,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handleHostIds.set(handle, LANE_HOST);
    try {
      noteNewTaskBot(LANE_HOST, EPIC_ID, CHAT);
      expect(readChatPowers(handle, CHAT, LANE_HOST)).toBe("full");

      // Record arrives with no hook mounted -> marker retires immediately.
      handle.store
        .getState()
        .applyChatRecords([{ ...baseRecord, chatKind: "agent" }], null);
      expect(isNewTaskBotPending(LANE_HOST, EPIC_ID, CHAT)).toBe(false);

      // Row is removed again -> marker does not come back.
      handle.store.getState().applyChatRecords([], null);
      expect(readChatPowers(handle, CHAT, LANE_HOST)).toBe("unknown");

      // Kind-less record arriving on the lane with no migration result retires
      // the marker and never yields "full".
      noteNewTaskBot(LANE_HOST, EPIC_ID, CHAT);
      handle.store.getState().applyChatRecords([baseRecord], null);
      expect(isNewTaskBotPending(LANE_HOST, EPIC_ID, CHAT)).toBe(false);
      expect(readChatPowers(handle, CHAT, LANE_HOST)).toBe("unknown");
    } finally {
      handle.dispose();
    }
  });

  it("forgets the note when the task session is released with no row, so reopening reads unknown in hook and dispatch", () => {
    const reopenEpicId = "epic-reopen-powers";
    const acquireSession = () => {
      const handle = getOpenEpicRegistry().acquire(reopenEpicId, () =>
        openStoreForTest({
          epicId: reopenEpicId,
          userId: OWNER,
          factories: silentLaneFactories(),
          writeCommand: null,
        }),
      );
      handleHostIds.set(handle, LANE_HOST);
      return handle;
    };

    noteNewTaskBot(LANE_HOST, reopenEpicId, CHAT);
    const first = acquireSession();
    expect(readChatPowers(first, CHAT, LANE_HOST)).toBe("full");
    expect(
      renderHook(() => useChatPowers(CHAT, LANE_HOST), {
        wrapper: inTask(reopenEpicId),
      }).result.current,
    ).toBe("full");

    releaseOpenEpicSession(reopenEpicId);
    expect(isNewTaskBotPending(LANE_HOST, reopenEpicId, CHAT)).toBe(false);

    const reopened = acquireSession();
    expect(readChatPowers(reopened, CHAT, LANE_HOST)).toBe("unknown");
    expect(
      renderHook(() => useChatPowers(CHAT, LANE_HOST), {
        wrapper: inTask(reopenEpicId),
      }).result.current,
    ).toBe("unknown");
  });
});

describe("useChatRowPowers", () => {
  const EPIC_ID = "epic-row-powers";
  const OTHER_HOST = "host-elsewhere";

  function InTask(props: { readonly children: ReactNode }): ReactNode {
    return createElement(
      EpicSessionContext,
      { value: __getOpenEpicRegistryForTests().peek(EPIC_ID) },
      props.children,
    );
  }

  function rowPowers(hostId: string | null): string {
    return renderHook(() => useChatRowPowers("unheld-chat", hostId), {
      wrapper: InTask,
    }).result.current;
  }

  beforeEach(() => {
    warmEpic(EPIC_ID, []);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, LANE_HOST);
  });

  afterEach(() => {
    coolAllEpics();
    world.versions.clear();
    world.appVersion = "2.0.0";
  });

  it("is older for a chat on another computer the directory says runs an older Traycer", () => {
    world.versions.set(OTHER_HOST, "1.9.0");

    expect(rowPowers(OTHER_HOST)).toBe("older");
  });

  it("stays unknown on the task's own computer, even when the directory says it is older", () => {
    world.versions.set(LANE_HOST, "1.9.0");

    expect(rowPowers(LANE_HOST)).toBe("unknown");
  });

  it("stays unknown on another computer whose version the directory does not know", () => {
    world.versions.set(OTHER_HOST, null);

    expect(rowPowers(OTHER_HOST)).toBe("unknown");
    expect(rowPowers("host-not-in-the-directory")).toBe("unknown");
  });

  it("stays unknown on another computer that runs a current Traycer", () => {
    world.versions.set(OTHER_HOST, "2.0.0");

    expect(rowPowers(OTHER_HOST)).toBe("unknown");
  });

  it("stays unknown for a chat with no host", () => {
    expect(rowPowers(null)).toBe("unknown");
  });
});
