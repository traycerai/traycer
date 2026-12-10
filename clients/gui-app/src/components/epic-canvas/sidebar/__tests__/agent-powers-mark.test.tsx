/**
 * The mark on an Agents-tree row whose chat is read-only or set aside while
 * the task's chats are updated: the Bots tab's lock, with the chat's own
 * notice as its tooltip, and the Bots tab's row line in the row's accessible
 * name. A chat a person may write to, a row whose published-copy lock already
 * shows, and a row that is not a chat carry none.
 *
 * The rows are the real `ChatTreePanelBody` over a real epic store whose
 * chats and migration result a case sets; only the host hooks the tree reads
 * are stood in (`chat-tree-host-mocks`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import { AgentPowersMark } from "@/components/epic-canvas/sidebar/agent-powers-mark";
import { useAgentPowersMark } from "@/components/epic-canvas/sidebar/use-agent-powers-mark";
import {
  CHAT_POWERS_ROW_LINE,
  chatPowersNotice,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setOwnerReachability } from "./chat-tree-host-mocks";
import {
  openChatSession,
  renderChatTree,
  type SeedChat,
} from "./chat-tree-test-support";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).hostClientForHostIdMock(
    importOriginal,
  ),
);
vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () => (await import("./chat-tree-host-mocks")).taskHostsViewMock,
);
vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () => (await import("./chat-tree-host-mocks")).ownerPrReferencesMock,
);
vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (await import("./chat-tree-host-mocks")).notificationIndicatorsMock(
      importOriginal,
    ),
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).hostReachabilityMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).cloudChatQueriesMock(importOriginal),
);
vi.mock("@/lib/epic-selectors", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).epicSelectorsMock(importOriginal),
);

/** The computer the seeded chats live on, and the one the task's lane is bound to. */
const LANE_HOST = "host-a";

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

const SEEDED: readonly SeedChat[] = [
  { id: "chat-bare", parentId: null, updatedAt: 90 },
  { id: "chat-unchecked", parentId: null, updatedAt: 80 },
  { id: "chat-updating", parentId: null, updatedAt: 70 },
  { id: "chat-set-aside", parentId: null, updatedAt: 60 },
  { id: "chat-bot", parentId: null, updatedAt: 50 },
];

let session: OpenedStoreForTest | null = null;

beforeEach(() => {
  chatTreeLayout.reset();
  setOwnerReachability("reachable", undefined, undefined);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  cleanup();
  session?.dispose();
  session = null;
  resetNegotiatedManifests();
  setOwnerReachability("reachable", undefined, undefined);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function mount(
  result: Partial<ChatMigrationResult> | null,
  ownedBy: string | null,
): OpenedStoreForTest {
  const opened = openChatSession(SEEDED);
  session = opened;
  handleHostIds.set(opened, LANE_HOST);
  // `chat-bot` states its kind; the others state none.
  const { chats } = opened.store.getState();
  opened.store.setState({
    chats: {
      ...chats,
      byId: {
        ...chats.byId,
        "chat-bot": { ...chats.byId["chat-bot"], chatKind: "bot" },
        // The owner a published copy is read by.
        ...(ownedBy === null
          ? {}
          : { "chat-bare": { ...chats.byId["chat-bare"], userId: ownedBy } }),
      },
    },
    ...(result === null
      ? {}
      : {
          chatMigration: {
            generation: "generation-1",
            seq: 1,
            result: { ...DONE, ...result },
            lastFinished: null,
          },
        }),
  });
  renderChatTree(opened);
  return opened;
}

function rowLabel(chatId: string): string {
  return (
    screen
      .getByTestId(`epic-sidebar-item-${chatId}`)
      .getAttribute("aria-label") ?? ""
  );
}

function powersMark(chatId: string): HTMLElement | null {
  return screen.queryByTestId(`epic-sidebar-tree-powers-${chatId}`);
}

describe("an Agents-tree row whose chat is read-only or set aside", () => {
  it("locks a kind-less chat of the lane's host with no update result, with the notice as its tooltip and the line in its name", () => {
    mount(null, null);

    const mark = powersMark("chat-bare");
    expect(mark?.getAttribute("data-chat-powers")).toBe("unknown");
    expect(mark?.getAttribute("aria-hidden")).toBe("true");
    expect(rowLabel("chat-bare")).toBe("Title chat-bare, Not ready yet");
  });

  it.each([
    {
      chat: "chat-bare",
      result: null,
      notice: chatPowersNotice("unknown", "bot"),
    },
    {
      chat: "chat-set-aside",
      result: {
        setAsideChatIds: [{ ownerUserId: "x", chatId: "chat-set-aside" }],
      },
      notice: chatPowersNotice("set-aside", "bot"),
    },
  ] as const)(
    "says the chat's own notice in $chat's tooltip",
    async (input) => {
      mount(input.result, null);
      const user = userEvent.setup({ delay: null });

      await user.hover(powersMark(input.chat) ?? document.body);

      const tips = await screen.findAllByRole("tooltip");
      expect(tips.map((tip) => tip.textContent)).toContain(input.notice);
    },
  );

  it.each([
    {
      chat: "chat-bare",
      result: { kindlessAreUpdating: true },
      powers: "updating",
    },
    {
      chat: "chat-unchecked",
      result: {
        uncheckedChatIds: [{ ownerUserId: "x", chatId: "chat-unchecked" }],
      },
      powers: "unchecked",
    },
    {
      chat: "chat-set-aside",
      result: {
        setAsideChatIds: [{ ownerUserId: "x", chatId: "chat-set-aside" }],
      },
      powers: "set-aside",
    },
  ] as const)(
    "marks $chat $powers, with that row line in its name",
    ({ chat, result, powers }) => {
      mount(result, null);

      expect(powersMark(chat)?.getAttribute("data-chat-powers")).toBe(powers);
      expect(rowLabel(chat)).toBe(
        `Title ${chat}, ${CHAT_POWERS_ROW_LINE[powers]}`,
      );
    },
  );

  it("marks a chat on a computer that runs an older Traycer, whatever kind it states", () => {
    // A complete handshake that lacks the labelling call: an older Traycer.
    recordNegotiatedHostManifest(LANE_HOST, {
      "epic.listChatRecords": { major: 1, minor: 1 },
    });
    mount({}, null);

    expect(powersMark("chat-bot")?.getAttribute("data-chat-powers")).toBe(
      "older",
    );
    expect(rowLabel("chat-bot")).toBe(
      `Title chat-bot, ${CHAT_POWERS_ROW_LINE.older}`,
    );
  });

  it("marks only the chats that are not open: a stated bot, beside them, carries none and keeps its plain name", () => {
    mount({ kindlessAreUpdating: true }, null);

    expect(powersMark("chat-bot")).toBeNull();
    expect(rowLabel("chat-bot")).toBe("Title chat-bot");
    expect(powersMark("chat-bare")).not.toBeNull();
  });

  it("marks none when the lane says the chat is exempt", () => {
    mount(
      {
        kindlessAreUpdating: true,
        exemptChatIds: [{ ownerUserId: "x", chatId: "chat-bare" }],
      },
      null,
    );

    expect(powersMark("chat-bare")).toBeNull();
    expect(rowLabel("chat-bare")).toBe("Title chat-bare");
  });
});

describe("an Agents-tree row whose published-copy lock shows", () => {
  it("keeps that lock alone, with no powers mark and no row line in its name", () => {
    setOwnerReachability("unreachable", "Ada's Mac", "remote");
    mount(null, "user-1");

    expect(
      screen.getByTestId("epic-sidebar-tree-lock-chat-bare"),
    ).not.toBeNull();
    expect(powersMark("chat-bare")).toBeNull();
    expect(rowLabel("chat-bare")).not.toContain(CHAT_POWERS_ROW_LINE.unknown);
  });
});

describe("useAgentPowersMark", () => {
  function markFor(
    chatId: string,
    kind: Parameters<typeof useAgentPowersMark>[2],
    hasCopyLock: boolean,
  ) {
    const opened = openChatSession(SEEDED);
    session = opened;
    handleHostIds.set(opened, LANE_HOST);
    const { result } = renderHook(
      () => useAgentPowersMark(chatId, LANE_HOST, kind, hasCopyLock),
      {
        wrapper: (props: { readonly children: React.ReactNode }) => (
          <TooltipProvider>
            <EpicSessionContext.Provider value={opened}>
              {props.children}
            </EpicSessionContext.Provider>
          </TooltipProvider>
        ),
      },
    );
    return result.current;
  }

  it("is the mark of a chat that is not open", () => {
    expect(markFor("chat-bare", "chat", false)).toEqual({
      powers: "unknown" satisfies ChatPowers,
      line: CHAT_POWERS_ROW_LINE.unknown,
    });
  });

  it("is none for a row that is not a chat, whatever the chat's powers", () => {
    expect(markFor("chat-bare", "spec", false)).toEqual({
      powers: null,
      line: null,
    });
  });

  it("is none for a row whose published-copy lock shows", () => {
    expect(markFor("chat-bare", "chat", true)).toEqual({
      powers: null,
      line: null,
    });
  });
});

describe("AgentPowersMark's tooltip names the chat by its kind", () => {
  function markOf(chatId: string, powers: Exclude<ChatPowers, "full">) {
    const opened = openChatSession(SEEDED);
    session = opened;
    const { chats } = opened.store.getState();
    opened.store.setState({
      chats: {
        ...chats,
        byId: {
          ...chats.byId,
          "chat-bot": { ...chats.byId["chat-bot"], chatKind: "bot" },
          "chat-bare": { ...chats.byId["chat-bare"], chatKind: "thread" },
        },
      },
    });
    render(
      <TooltipProvider>
        <EpicSessionContext.Provider value={opened}>
          <AgentPowersMark
            powers={powers}
            chatId={chatId}
            testId="powers-mark"
          />
        </EpicSessionContext.Provider>
      </TooltipProvider>,
    );
  }

  async function tooltipTexts(): Promise<readonly (string | null)[]> {
    const user = userEvent.setup({ delay: null });
    await user.hover(screen.getByTestId("powers-mark"));
    return (await screen.findAllByRole("tooltip")).map(
      (tip) => tip.textContent,
    );
  }

  it.each([
    ["chat-bot", "bot"],
    ["chat-bare", "thread"],
  ] as const)(
    "says %s is a %s in the read-only notices",
    async (chatId, kind) => {
      markOf(chatId, "updating");
      expect(await tooltipTexts()).toContain(
        chatPowersNotice("updating", kind),
      );
      expect(await tooltipTexts()).toContain(
        `This ${kind} is read-only until its update finishes.`,
      );
    },
  );

  it("says the set-aside notice with the bot", async () => {
    markOf("chat-bot", "set-aside");
    expect(await tooltipTexts()).toContain(
      "This bot couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.",
    );
  });

  it("says agent for a chat the task holds no row for, and draws nothing for no powers", async () => {
    markOf("chat-missing", "unchecked");
    expect(await tooltipTexts()).toContain(
      "We couldn't finish checking this agent. It's read-only for now.",
    );
    cleanup();
    render(
      <AgentPowersMark powers={null} chatId="chat-bot" testId="powers-mark" />,
    );
    expect(screen.queryByTestId("powers-mark")).toBeNull();
  });
});
