/**
 * The role a task's chat reads as in the task panel is decided by the parent
 * kind its record states (`chatParentKindSchema`), never by what the task's
 * artifact slices hold: every session here has none. Read through the panel's
 * own hooks over a real open-epic session, with the rows arriving through
 * `applyChatRecords` as the list does.
 */
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type {
  ChatParentKind,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import { taskChatRole } from "@/components/task-bots/chat-rows";
import type { TaskChatRole } from "@/lib/bots-in-tasks/classify-task-chat";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  useOpenTaskAgentsOutsideBots,
  useOpenTaskBotAgents,
  useOpenTaskBots,
} from "../use-task-bots";

const EPIC_ID = "epic-parent-kind-roles";

function row(
  chatId: string,
  parentChatId: string | null,
  parentKind: ChatParentKind,
  overrides: Partial<CompatibleChatRecordSummary>,
): CompatibleChatRecordSummary {
  const base: CompatibleChatRecordSummary = {
    chatId,
    ownerUserId: "user-a",
    originHostId: "host-1",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId,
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
    parentKind,
    ownerEpoch: 0,
  };
  return Object.assign(base, overrides);
}

interface Panel {
  readonly apply: (rows: ReadonlyArray<CompatibleChatRecordSummary>) => void;
  /** The settled role of a chat, `null` while its parent is not settled. */
  readonly role: (chatId: string) => TaskChatRole | null;
  /** The parent a chat's held row names. */
  readonly parentOf: (chatId: string) => {
    readonly id: string | null;
    readonly kind: ChatParentKind | undefined;
  };
  /** Ids of the listed bots. */
  readonly bots: () => string[];
  /** Ids of the agents listed under a bot. */
  readonly agentsUnderBots: () => string[];
  /** Ids of the agents listed under no bot. */
  readonly agentsOutsideBots: () => string[];
}

function openPanel(): Panel {
  warmEpic(EPIC_ID, []);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  expect(handle.store.getState().artifacts.allIds).toEqual([]);
  expect(handle.store.getState().deletedArtifacts.allIds).toEqual([]);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  }
  const { result } = renderHook(
    () => {
      const bots = useOpenTaskBots(EPIC_ID);
      const placed = useOpenTaskBotAgents(EPIC_ID, bots);
      const outside = useOpenTaskAgentsOutsideBots(EPIC_ID, placed);
      return { bots, placed, outside };
    },
    { wrapper: Session },
  );
  return {
    apply: (rows) => {
      act(() => {
        handle.store.getState().applyChatRecords(rows, null);
      });
    },
    role: (chatId) => taskChatRole(handle.store.getState(), chatId),
    parentOf: (chatId) => {
      const held = handle.store.getState().chats.byId[chatId];
      return { id: held.parentId, kind: held.parentKind };
    },
    bots: () => result.current.bots.map((bot) => bot.chat.id),
    agentsUnderBots: () =>
      result.current.placed.flatMap((entry) =>
        entry.agents.map((agent) => agent.chat.id),
      ),
    agentsOutsideBots: () =>
      result.current.outside.map((agent) => agent.chat.id),
  };
}

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("a task chat with no stated kind, by the parent kind its row states", () => {
  it.each(["artifact", "deleted-artifact"] as const)(
    "reads a chat whose parent is stated %s as the artifact's chat: not a bot, and no agent",
    (parentKind) => {
      const panel = openPanel();

      panel.apply([
        row("top", null, "none", {}),
        row("art", "a-1", parentKind, {}),
      ]);

      expect(panel.role("art")).toBe("artifact-chat");
      expect(panel.bots()).toEqual(["top"]);
      expect(panel.agentsUnderBots()).toEqual([]);
      expect(panel.agentsOutsideBots()).toEqual([]);
    },
  );

  it("reads a chat under a chat of the task as that bot's agent", () => {
    const panel = openPanel();

    panel.apply([
      row("top", null, "none", {}),
      row("worker", "top", "chat", {}),
    ]);

    expect(panel.role("worker")).toBe("agent");
    expect(panel.bots()).toEqual(["top"]);
    expect(panel.agentsUnderBots()).toEqual(["worker"]);
  });

  it("reads a chat at the root as a bot", () => {
    const panel = openPanel();

    panel.apply([row("top", null, "none", {})]);

    expect(panel.role("top")).toBe("bot");
    expect(panel.bots()).toEqual(["top"]);
  });

  it("places a chat whose parent kind is unconfirmed under its bot when the parent is a chat of the task", () => {
    const panel = openPanel();

    panel.apply([
      row("top", null, "none", {}),
      row("worker", "top", "unconfirmed", {}),
    ]);

    expect(panel.role("worker")).toBe("agent");
    expect(panel.bots()).toEqual(["top"]);
    expect(panel.agentsUnderBots()).toEqual(["worker"]);
    expect(panel.agentsOutsideBots()).toEqual([]);
  });

  it("lists a chat whose parent kind is unconfirmed and parent is absent nowhere, as a bot or an agent", () => {
    const panel = openPanel();

    panel.apply([
      row("top", null, "none", {}),
      row("pending", "not-here", "unconfirmed", {}),
    ]);

    expect(panel.role("pending")).toBeNull();
    expect(panel.bots()).toEqual(["top"]);
    expect(panel.agentsUnderBots()).toEqual([]);
    expect(panel.agentsOutsideBots()).toEqual([]);
  });

  it("moves a pending chat to its settled role when its kind arrives at an equal revision", () => {
    const panel = openPanel();
    panel.apply([
      row("top", null, "none", {}),
      row("late-art", "a-1", "unconfirmed", {}),
    ]);
    expect(panel.role("late-art")).toBeNull();
    expect(panel.agentsUnderBots()).toEqual([]);

    panel.apply([
      row("top", null, "none", {}),
      row("late-art", "a-1", "artifact", {}),
    ]);

    expect(panel.role("late-art")).toBe("artifact-chat");
    expect(panel.agentsUnderBots()).toEqual([]);
    expect(panel.bots()).toEqual(["top"]);
  });

  it("settles a chat reparented at an equal revision to its new parent's kind, not the old one's", () => {
    const panel = openPanel();
    panel.apply([
      row("top", null, "none", {}),
      row("mover", "a-1", "artifact", { docResident: true, revision: 0 }),
    ]);
    expect(panel.role("mover")).toBe("artifact-chat");

    panel.apply([
      row("top", null, "none", {}),
      row("mover", "top", "unconfirmed", { docResident: true, revision: 0 }),
    ]);

    expect(panel.parentOf("mover")).toEqual({
      id: "top",
      kind: "unconfirmed",
    });
    expect(panel.role("mover")).toBe("agent");
    expect(panel.bots()).toEqual(["top"]);
    expect(panel.agentsUnderBots()).toEqual(["mover"]);
  });
});
