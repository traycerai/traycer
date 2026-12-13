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
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
  noteTaskBotCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import {
  chatPowersIn,
  statedKindOn,
  useChatPowers,
  useChatRowPowers,
} from "@/lib/bots-in-tasks/use-chat-powers";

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

  it("reads the kind of a row with no host, a legacy or carried row, as this chat's", () => {
    const carried = {
      ...STATE,
      chats: {
        allIds: [CHAT],
        byId: {
          [CHAT]: {
            ...chatProjection(CHAT, { hostId: null, userId: OWNER }),
            chatKind: "bot" as const,
          },
        },
      },
      chatMigration: { ...STATE.chatMigration, result: null },
    };

    expect(
      chatPowersIn(
        carried,
        { chatId: CHAT, hostId: LANE_HOST },
        LANE_HOST,
        NONE,
      ),
    ).toBe("full");
  });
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

  function InTask(props: { readonly children: ReactNode }): ReactNode {
    return createElement(
      EpicSessionContext,
      { value: __getOpenEpicRegistryForTests().peek(EPIC_ID) },
      props.children,
    );
  }

  beforeEach(() => {
    warmEpic(EPIC_ID, []);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, LANE_HOST);
  });

  afterEach(() => {
    forgetChatCreatedHere(CHAT);
    coolAllEpics();
  });

  it("gives full powers to a task bot created here with no record yet", () => {
    noteTaskBotCreatedHere(CHAT);

    const { result } = renderHook(() => useChatPowers(CHAT, LANE_HOST), {
      wrapper: InTask,
    });

    expect(result.current).toBe("full");
  });

  it("stays unknown for a chat with no record that was not created here", () => {
    const { result } = renderHook(() => useChatPowers(CHAT, LANE_HOST), {
      wrapper: InTask,
    });

    expect(result.current).toBe("unknown");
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
