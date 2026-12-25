import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { CourierBotExchangeLine } from "@/components/courier/courier-bot-exchange-line";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import type { EpicCanvasDragSourceData } from "@/components/epic-canvas/dnd/dnd";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";

const openConversation = vi.hoisted(() => vi.fn());
const onDrag = vi.hoisted(() =>
  vi.fn<(source: EpicCanvasDragSourceData | null) => void>(),
);

vi.mock("@/components/task-bots/task-panel/task-panel-open", () => ({
  openTaskChat: vi.fn(),
}));
vi.mock("@/components/agent-conversation/use-open-agent-conversation", () => ({
  useOpenAgentConversation: () => openConversation,
}));
afterEach(() => {
  cleanup();
  coolAllEpics();
  vi.clearAllMocks();
});
const TASK = "exchange-line-component-task";
interface ExchangeLineFixture {
  readonly messages: number;
  readonly failed: number;
  readonly failedPeers: string[];
  readonly scope: "present" | "absent";
}

function mount(
  peers: string[],
  direction: "sent" | "received" | "both",
  messages: number,
) {
  return mountWithTitles(peers, direction, new Map(), {
    messages,
    failed: 0,
    failedPeers: [],
    scope: "present",
  });
}

function mountWithTitles(
  peers: string[],
  direction: "sent" | "received" | "both",
  titles: ReadonlyMap<string, string>,
  fixture: ExchangeLineFixture,
) {
  const chats = peers.map((id, index) =>
    chatProjection(id, {
      title: titles.get(id) ?? `Peer ${index + 1}`,
      chatKind: id.includes("thread") ? "thread" : "bot",
      ...(id.includes("thread") ? { threadOf: "bot-parent" } : {}),
    }),
  );
  warmEpic(TASK, [
    chatProjection("bot-parent", { title: "Bot", chatKind: "bot" }),
    chatProjection("own", { title: "Release bot", chatKind: "bot" }),
    ...chats,
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(TASK);
  if (handle === null) throw new Error("task missing");
  handleHostIds.set(handle, "host-a");
  const scope = {
    taskId: TASK,
    chatId: "own",
    hostId: "host-a",
    botChatId: "own",
    botName: "Bot",
    botTitle: "Bot",
    canCreateThread: true,
  };
  const { scope: scopePresence, ...counts } = fixture;
  const line = (
    <CourierBotExchangeLine
      exchange={{ direction, peers, ...counts, messageId: "message-1" }}
      findUnitId="exchange-line"
    />
  );
  return render(
    <DragSurface onDrag={onDrag}>
      <EpicSessionContext value={handle}>
        <EpicViewTabContext value="view-tab">
          {scopePresence === "present" ? (
            <CourierChatScopeContext value={scope}>
              {line}
            </CourierChatScopeContext>
          ) : (
            line
          )}
        </EpicViewTabContext>
      </EpicSessionContext>
    </DragSurface>,
  );
}

describe("CourierBotExchangeLine", () => {
  it.each([
    [1, "Messaged Peer 1"],
    [2, "Messaged Peer 1 and Peer 2"],
    [3, "Messaged Peer 1 Peer 2 and Peer 3"],
    [4, "Messaged Peer 1 Peer 2 and 2 others"],
  ] as const)("names up to three of %i peers", (count, expected) => {
    mount(
      Array.from({ length: count }, (_, index) => `peer-${index + 1}`),
      "sent",
      1,
    );
    const lineText =
      screen.getByText("Messaged").parentElement?.textContent ?? "";
    expect(lineText.replace(/[\s,]/g, "")).toBe(expected.replace(/[\s,]/g, ""));
  });
  it("names a thread and opens the named task chat", () => {
    mount(["peer-thread"], "sent", 1);
    fireEvent.click(screen.getByRole("button", { name: /Peer 1/ }));
    expect(openTaskChat).toHaveBeenCalledWith(TASK, "peer-thread", null);
    expect(openConversation).not.toHaveBeenCalled();
  });

  it("opens the conversation from the line's own button, by pointer or key", async () => {
    mount(["peer-1"], "sent", 1);
    fireEvent.click(
      screen.getByRole("button", { name: "Read these messages" }),
    );
    expect(openConversation).toHaveBeenCalledWith({
      epicId: TASK,
      from: "own",
      to: "peer-1",
      messageId: "message-1",
    });
    cleanup();
    vi.clearAllMocks();
    mount(["peer-1"], "sent", 1);
    const chevron = screen.getByRole("button", { name: "Read these messages" });
    expect(screen.queryByRole("menu")).toBeNull();
    const user = userEvent.setup();
    chevron.focus();
    await user.keyboard("{Enter}");
    expect(openConversation).toHaveBeenCalledWith({
      epicId: TASK,
      from: "own",
      to: "peer-1",
      messageId: "message-1",
    });
  });

  it("offers and opens each conversation from a line with multiple peers", async () => {
    mount(["peer-1", "peer-2"], "sent", 1);
    const user = userEvent.setup();
    const open = screen.getByRole("button", { name: "Read these messages" });
    await user.click(open);
    const entries = screen.getAllByRole("menuitem");
    expect(entries).toHaveLength(2);
    expect(entries[0].textContent.replace(/\s/g, "")).toBe("Releasebot⇄Peer1");
    expect(entries[1].textContent.replace(/\s/g, "")).toBe("Releasebot⇄Peer2");
    await user.click(entries[1]);
    expect(openConversation).toHaveBeenCalledWith({
      epicId: TASK,
      from: "own",
      to: "peer-2",
      messageId: null,
    });

    await user.click(open);
    await user.click(
      screen.getByRole("menuitem", { name: /Release bot.*Peer 1/ }),
    );
    expect(openConversation).toHaveBeenLastCalledWith({
      epicId: TASK,
      from: "own",
      to: "peer-1",
      messageId: "message-1",
    });
  });

  it("opens a multiple-peer menu only on completed pointer, click, or key activation", async () => {
    mount(["peer-1", "peer-2"], "sent", 1);
    const open = screen.getByRole("button", { name: "Read these messages" });

    fireEvent.pointerDown(open, {
      button: 0,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
    });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.pointerCancel(open, {
      button: 0,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
    });
    expect(screen.queryByRole("menu")).toBeNull();

    const user = userEvent.setup();
    await user.click(open);
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);

    await user.keyboard("{Escape}");
    fireEvent.click(open, { detail: 0 });
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);

    await user.keyboard("{Escape}");
    open.focus();
    await user.keyboard("{Enter}");
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  });
  it("reads received peers as Heard from names", () => {
    mount(["peer-1", "peer-2"], "received", 1);
    const lineText =
      screen.getByText("Heard from").parentElement?.textContent ?? "";
    expect(lineText.replace(/[\s,]/g, "")).toBe("HeardfromPeer1andPeer2");
  });

  it("shows the count for one peer in both directions", () => {
    mount(["peer-1"], "both", 4);
    expect(screen.getByText("Exchanged 4 messages with")).toBeTruthy();
  });

  it("shows a sent count after the peer name", () => {
    mount(["peer-1"], "sent", 2);
    expect(screen.getByText("twice", { exact: true })).toBeTruthy();
  });

  it.each(["sent", "received"] as const)(
    "does not display the reserved Traycer title on a %s line",
    (direction) => {
      mountWithTitles(
        ["reserved-chat-123"],
        direction,
        new Map([["reserved-chat-123", "Traycer"]]),
        { messages: 1, failed: 0, failedPeers: [], scope: "present" },
      );
      const line = screen.getByText(
        direction === "sent" ? "Messaged" : "Heard from",
      ).parentElement;
      expect(line?.textContent).toContain("reserved…");
      expect(line?.textContent).not.toContain("Traycer");
    },
  );

  it("uses New bot for a peer with an empty title", () => {
    mountWithTitles(["peer-empty"], "received", new Map([["peer-empty", ""]]), {
      messages: 1,
      failed: 0,
      failedPeers: [],
      scope: "present",
    });
    expect(screen.getByText("Heard from").parentElement?.textContent).toContain(
      "New bot",
    );
  });

  it("opens once on middle click and ignores a press moved beyond the click slop", () => {
    mount(["peer-1"], "sent", 1);
    const button = screen.getByRole("button", { name: /Peer 1/ });
    fireEvent(
      button,
      new MouseEvent("auxclick", { bubbles: true, button: 1, detail: 1 }),
    );
    expect(openTaskChat).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();
    fireEvent.mouseDown(button, { clientX: 10, clientY: 10 });
    fireEvent.click(button, { clientX: 15, clientY: 10, detail: 1 });
    expect(openTaskChat).not.toHaveBeenCalled();
  });

  it("labels received conversation lines as heard from their peer", () => {
    mount(["peer-1"], "received", 1);
    expect(screen.getByText("Heard from").parentElement?.textContent).toContain(
      "Peer 1",
    );
  });

  it("says a scoped failure once in the button name and hides the drawn words", () => {
    mountWithTitles(["peer-1"], "sent", new Map(), {
      messages: 1,
      failed: 1,
      failedPeers: ["peer-1"],
      scope: "present",
    });
    const opener = screen.getByRole("button", {
      name: "Read these messages, not delivered",
    });
    expect(opener.getAttribute("aria-label")).toBe(
      "Read these messages, not delivered",
    );
    expect(
      screen
        .getByText("not delivered", { exact: true })
        .closest('[aria-hidden="true"]'),
    ).not.toBeNull();
  });

  it("exposes an unscoped failure through its drawn words exactly once", () => {
    mountWithTitles(["peer-1"], "sent", new Map(), {
      messages: 1,
      failed: 1,
      failedPeers: ["peer-1"],
      scope: "absent",
    });
    const words = screen.getAllByText("not delivered", { exact: true });
    expect(words).toHaveLength(1);
    expect(words[0]?.getAttribute("aria-hidden")).toBeNull();
    expect(words[0]?.closest('[aria-hidden="true"]')).toBeNull();
  });

  it("names the failed chats in a several-peer button name", () => {
    mountWithTitles(["peer-1", "peer-2"], "sent", new Map(), {
      messages: 3,
      failed: 2,
      failedPeers: ["peer-1", "peer-2"],
      scope: "present",
    });
    expect(
      screen.getByRole("button", {
        name: "Read these messages, 2 not delivered to Peer 1 and Peer 2",
      }),
    ).toBeTruthy();
  });
});

describe("dragging a name in a line", () => {
  it("carries the named chat, opening neither it nor the conversation", () => {
    mount(["peer-thread"], "sent", 1);
    const name = screen.getByRole("button", { name: /Peer 1/ });

    dragWithMouse(name, document.body);

    expect(onDrag.mock.calls).toMatchObject([
      [
        {
          kind: "sidebar-node",
          epicId: TASK,
          viewTabId: "view-tab",
          hostId: "host-a",
          nodeId: "peer-thread",
          chatRow: true,
          rowKind: null,
        },
      ],
    ]);
    expect(openTaskChat).not.toHaveBeenCalled();
    expect(openConversation).not.toHaveBeenCalled();
  });

  it("does not drag a chat being moved", () => {
    mount(["peer-1"], "sent", 1);
    const handle = __getOpenEpicRegistryForTests().peek(TASK);
    if (handle === null) throw new Error("task missing");
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "peer-1": { ...state.chats.byId["peer-1"], pendingMove: true },
          },
        },
      }));
    });
    const name = screen.getByRole("button", { name: /Peer 1/ });

    dragWithMouse(name, document.body);

    expect(onDrag).not.toHaveBeenCalled();
    expect(name.classList).not.toContain("cursor-grab");
  });

  it("does not drag where there is no courier scope and a click opens nothing", () => {
    mountWithTitles(["peer-1"], "sent", new Map(), {
      messages: 1,
      failed: 0,
      failedPeers: [],
      scope: "absent",
    });
    const name = screen.getByRole("button", { name: /Peer 1/ });

    dragWithMouse(name, document.body);

    expect(onDrag).not.toHaveBeenCalled();
    expect(name.classList).not.toContain("cursor-grab");
  });
});
