import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

vi.mock("@/components/task-bots/task-panel/task-panel-open", () => ({
  openTaskChat: vi.fn(),
}));
afterEach(() => {
  cleanup();
  coolAllEpics();
  vi.clearAllMocks();
});
const TASK = "exchange-line-component-task";
function mount(peers: string[], direction: "sent" | "received") {
  return mountWithTitles(peers, direction, new Map());
}

function mountWithTitles(
  peers: string[],
  direction: "sent" | "received",
  titles: ReadonlyMap<string, string>,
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
  return render(
    <EpicSessionContext value={handle}>
      <CourierChatScopeContext value={scope}>
        <CourierBotExchangeLine exchange={{ direction, peers }} />
      </CourierChatScopeContext>
    </EpicSessionContext>,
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
    );
    const lineText =
      screen.getByText("Messaged").parentElement?.textContent ?? "";
    expect(lineText.replace(/[\s,]/g, "")).toBe(expected.replace(/[\s,]/g, ""));
  });
  it("names a thread and opens the named task chat", () => {
    mount(["peer-thread"], "sent");
    fireEvent.click(screen.getByRole("button", { name: /Peer 1/ }));
    expect(openTaskChat).toHaveBeenCalledWith(TASK, "peer-thread", null);
  });
  it("reads received peers as Heard from names", () => {
    mount(["peer-1", "peer-2"], "received");
    const lineText =
      screen.getByText("Heard from").parentElement?.textContent ?? "";
    expect(lineText.replace(/[\s,]/g, "")).toBe("HeardfromPeer1andPeer2");
  });

  it.each(["sent", "received"] as const)(
    "does not display the reserved Traycer title on a %s line",
    (direction) => {
      mountWithTitles(
        ["reserved-chat-123"],
        direction,
        new Map([["reserved-chat-123", "Traycer"]]),
      );
      const line = screen.getByText(
        direction === "sent" ? "Messaged" : "Heard from",
      ).parentElement;
      expect(line?.textContent).toContain("reserved…");
      expect(line?.textContent).not.toContain("Traycer");
    },
  );

  it("uses New bot for a peer with an empty title", () => {
    mountWithTitles(["peer-empty"], "received", new Map([["peer-empty", ""]]));
    expect(screen.getByText("Heard from").parentElement?.textContent).toContain(
      "New bot",
    );
  });

  it("opens once on middle click and ignores a press moved beyond the click slop", () => {
    mount(["peer-1"], "sent");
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
});
