import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import { MessageBotButton } from "@/components/epic-canvas/renderers/message-bot-button";
import {
  getOpenEpicRegistry,
  handleHostIds,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const EPIC_ID = "task-message-order";
const HOST = "host-message-order";
const release = chatProjection("release", {
  title: "Release helper",
  userId: "owner",
  hostId: HOST,
  chatKind: "bot",
  createdAt: 1,
});
const build = chatProjection("build", {
  title: "Build helper",
  userId: "owner",
  hostId: HOST,
  chatKind: "bot",
  createdAt: 2,
});
const docs = chatProjection("docs", {
  title: "Docs helper",
  userId: "owner",
  hostId: HOST,
  chatKind: "bot",
  createdAt: 3,
});
const worker = chatProjection("worker", {
  title: "Worker",
  userId: "owner",
  hostId: HOST,
  chatKind: "agent",
  parentId: "release",
  createdAt: 4,
});

function mount(chats: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, chats);
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("task not warm");
  handleHostIds.set(handle, HOST);
  useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  render(
    <OrganizationBotOrderFixture
      botOrders={[
        { taskId: EPIC_ID, version: "0", entries: ["me:docs", "me:build"] },
      ]}
    >
      <EpicSessionContext value={handle}>
        <TooltipProvider>
          <MessageBotButton epicId={EPIC_ID} chatId="worker" />
        </TooltipProvider>
      </EpicSessionContext>
    </OrganizationBotOrderFixture>,
  );
}

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
});

describe("Message another bot order", () => {
  it("orders other bots by the served order while keeping the worker's primary bot", () => {
    mount([release, build, docs, worker]);
    expect(screen.getByTestId("message-bot-primary").textContent).toBe(
      "Message Release helper",
    );

    fireEvent.keyDown(screen.getByTestId("message-bot-more"), {
      key: "ArrowDown",
    });

    expect(
      screen
        .getAllByTestId("message-bot-menu-item")
        .map((item) => item.getAttribute("data-chat-id")),
    ).toEqual(["docs", "build"]);
  });
});
