import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { Root } from "hast";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { TRAYCER_CHAT_TAG } from "@/markdown/plugins/const";
import { rehypeTraycerChat } from "@/markdown/plugins/rehype-traycer-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TraycerChatReference } from "@/markdown/components/traycer-chat-reference";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

// Opening the chat is not under test; the chip only has to be openable so it
// draws its label as a button.
vi.mock("@/markdown/components/use-traycer-reference-open", () => ({
  useTraycerReferenceOpenHandler: () => ({
    onOpen: () => undefined,
    sameEpicNodeRef: null,
  }),
}));

// The lookup a task this window has not mounted is read through.
const lookup = vi.hoisted(() => ({
  chat: null as { readonly title: string } | null,
}));
vi.mock("@/hooks/chats/use-epic-chat-title-query", () => ({
  useEpicChatTitleQuery: () => ({ data: { chat: lookup.chat } }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => ({}),
}));

function chat(overrides: Partial<ChatProjection>): ChatProjection {
  return {
    id: "chat-1",
    title: "",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: "host-a",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

function mountTask(rows: readonly ChatProjection[]): void {
  const session = newEmptyEpicSession("epic-live", "host-a");
  session.store.setState({
    chats: {
      allIds: rows.map((row) => row.id),
      byId: Object.fromEntries(rows.map((row) => [row.id, row])),
    },
  });
}

function renderChip(epicId: string): void {
  renderChipOf(epicId, "chat-1");
}

function renderChipOf(epicId: string, chatId: string): void {
  const queryClient = new QueryClient();
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
  render(
    <TraycerChatReference data-epic-id={epicId} data-chat-id={chatId}>
      written label
    </TraycerChatReference>,
    { wrapper },
  );
}

afterEach(() => {
  cleanup();
  lookup.chat = null;
  __getOpenEpicRegistryForTests().disposeAll();
});

describe("a chat chip of a task mounted in this window", () => {
  it.each([
    ["a bot", {}, "New bot"],
    ["a thread", { chatKind: "thread" as const }, "New thread"],
    ["a child agent", { parentId: "root" }, "Untitled agent"],
  ])("names an untitled %s %s", (_label, overrides, expected) => {
    mountTask([chat({ id: "root" }), chat(overrides)]);
    renderChip("epic-live");
    expect(screen.getByRole("button").textContent).toBe(expected);
  });

  it("shows the chat's title", () => {
    mountTask([chat({ title: "Release plan" })]);
    renderChip("epic-live");
    expect(screen.getByRole("button").textContent).toBe("Release plan");
  });
});

describe("a chat chip of a task this window has not mounted", () => {
  it("keeps Untitled agent for a looked-up untitled chat, whatever its kind", () => {
    lookup.chat = { title: "" };
    renderChip("epic-elsewhere");
    expect(screen.getByRole("button").textContent).toBe("Untitled agent");
  });

  it("shows a looked-up chat's title", () => {
    lookup.chat = { title: "Elsewhere" };
    renderChip("epic-elsewhere");
    expect(screen.getByRole("button").textContent).toBe("Elsewhere");
  });
});

describe("a chat chip written with a pre-cloud chat id", () => {
  it("looks the chat up under its cloud id", () => {
    const writtenId = `${"t".repeat(36)}-phase-conversation`;
    const tree: Root = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: TRAYCER_CHAT_TAG,
          properties: { epicId: "epic-live", chatId: writtenId },
          children: [],
        },
      ],
    };
    rehypeTraycerChat()(tree);
    const node = tree.children[0];
    if (node.type !== "element") throw new Error("the chip is an element");
    const chatId = node.properties["data-chat-id"];
    if (typeof chatId !== "string") throw new Error("the chip names a chat");
    mountTask([chat({ id: cloudChatIdOf(writtenId), title: "Phase chat" })]);

    renderChipOf("epic-live", chatId);

    expect(screen.getByRole("button").textContent).toBe("Phase chat");
  });
});
