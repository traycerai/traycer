import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { MobileTileLabel } from "@/components/epic-canvas/mobile/mobile-tile-label";
import {
  BOT_ID,
  SAVED_BOT_MARK,
  expectSavedLook,
  tileSavedWithMark,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

// The phone's front tab, tile bar and open-tabs menu all draw the icon this
// label hands them, so the marks pinned here are the marks of all three.

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

const EPIC_ID = "epic-tile-label";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function chatTileOn(id: string, hostId: string): EpicCanvasTileRef {
  return { id, instanceId: id, type: "chat", name: id, hostId };
}

function chatTile(id: string): EpicCanvasTileRef {
  return chatTileOn(id, "host-a");
}

function renderIcon(tile: EpicCanvasTileRef): HTMLElement {
  warmEpic(EPIC_ID, [
    chatProjection("bot-1", { chatKind: "bot" }),
    chatProjection("agent-1", { chatKind: "agent", parentId: "bot-1" }),
    chatProjection("thread-foreign", {
      chatKind: "thread",
      threadOf: "bot-1",
      ownedByViewer: false,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          {props.children}
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    );
  }
  return render(
    <MobileTileLabel epicId={EPIC_ID} tile={tile}>
      {(label) => label.icon}
    </MobileTileLabel>,
    { wrapper: Session },
  ).container;
}

describe("MobileTileLabel's icon for a chat tile", () => {
  it("is the worker mark, no mascot, for an agent", () => {
    const icon = renderIcon(chatTile("agent-1"));
    expect(icon.querySelector('[data-testid="worker-mark"]')).not.toBeNull();
    expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  });

  it("is the thread mark, no mascot, for a thread the viewer does not own", () => {
    const icon = renderIcon(chatTile("thread-foreign"));
    expect(icon.querySelector('[data-testid="thread-mark"]')).not.toBeNull();
    expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  });

  it("is a bot's own mascot for a bot", () => {
    const icon = renderIcon(chatTile("bot-1"));
    expect(
      icon.querySelector('[data-testid="bot-mascot-bot-1"]'),
    ).not.toBeNull();
  });

  it("is the chat glyph, no mascot, for a bot's id on another host than the record's", () => {
    const icon = renderIcon(chatTileOn("bot-1", "host-b"));
    expect(icon.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(icon.querySelector(".lucide-message-square")).not.toBeNull();
  });

  it("is the remembered bot while the task has not listed the chat", () => {
    const icon = renderIcon(
      tileSavedWithMark(chatTile(BOT_ID), SAVED_BOT_MARK),
    );
    expectSavedLook(icon, "xs");
  });
});
