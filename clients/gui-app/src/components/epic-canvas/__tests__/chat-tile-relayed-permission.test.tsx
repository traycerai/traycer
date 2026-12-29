import "./chat-tile-call-stubs";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PERMISSION_WAITING_REASON_OPENING } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  fileEditPermissionRequest,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import {
  relayedPermission,
  relayedChange,
  relayedListening,
  SENTRY_URL,
  type RelayedPermissionRequest,
} from "@/components/chat/__tests__/relayed-permission-fixture";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { layout } from "./chat-tile-call-mock-state";
import { assistantRecord } from "./chat-tile-courier-reactions-fixtures";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  hostState,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

const navigation = vi.hoisted(() => vi.fn());
vi.mock("@/components/task-bots/task-panel/open-chat-in-task", () => ({
  openTaskForChat: navigation,
}));

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.deferredTriggerSupported = true;
  layout.phone = false;
  layout.keyboardUp = false;
  navigation.mockReset();
});
afterEach(cleanUpQueueEditTileTest);

async function show(request: RelayedPermissionRequest): Promise<void> {
  renderChatTile();
  await screen.findByText("Host chat content");
  const callbacks = chatHarness.callbacks();
  const turn = assistantRecord("confirm-turn", 100, [
    {
      type: "approval",
      blockId: request.blockId,
      status: "completed",
      timestamp: 100,
      toolName: "outer-secret-tool",
      description: "outer secret description",
      inputSummary: "outer secret arguments",
      inputDetail: null,
      decision: { approved: false, reason: PERMISSION_WAITING_REASON_OPENING },
      request: stampOf(request.id, null, null),
    },
  ]);
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) =>
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: {
                ...frame.snapshot.chat,
                messages: [...frame.snapshot.chat.messages, turn],
              },
            },
          }),
      },
      "owner",
      [],
    );
    callbacks.onRequestFrame({
      kind: "requestOpened",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      request,
    });
  });
  await settleLegendList();
}

it.each([
  { phone: false, button: "Allow", decision: "allowOnce" },
  { phone: true, button: "Deny", decision: "deny" },
] as const)(
  "shows and decides a relayed command on phone=$phone",
  async ({ phone, button, decision }) => {
    layout.phone = phone;
    await show(relayedPermission("npm test"));
    const source = await screen.findByRole("button", {
      name: "From Scout in Release",
    });
    const section = source.closest("section[data-request-card]");
    if (!(section instanceof HTMLElement))
      throw new Error("Expected request card");
    const body = within(section).getByText("Run this command?");
    expect(within(section).getByText("npm test")).toBeDefined();
    expect(
      source.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      within(section).queryByText(/outer secret|target-host|target-request/i),
    ).toBeNull();
    expect(
      within(section).queryByRole("button", { name: /always|in this chat/i }),
    ).toBeNull();
    expect(
      within(section).getByRole("button", { name: "Allow" }),
    ).toBeDefined();
    expect(within(section).getByRole("button", { name: "Deny" })).toBeDefined();
    fireEvent.click(source);
    expect(navigation).toHaveBeenCalledWith(
      expect.anything(),
      { taskId: "source-task", chatId: "source-chat" },
      expect.any(Function),
    );
    fireEvent.click(within(section).getByRole("button", { name: button }));
    await waitFor(() =>
      expect(chatHarness.sent).toContainEqual(
        expect.objectContaining({
          kind: "requestDecide",
          requestId: "confirm-1",
          decision,
        }),
      ),
    );
  },
);

it("shows a relayed file edit with unnamed source fallback", async () => {
  const request = relayedPermission("npm test");
  const edit = fileEditPermissionRequest("original", ["src/config.ts"], {});
  await show({
    ...request,
    payload: {
      ...request.payload,
      relayed: {
        ...request.payload.relayed,
        approval: edit.payload.approval,
        source: {
          ...request.payload.relayed.source,
          epicTitle: null,
          agentName: null,
        },
      },
    },
  });
  expect(
    await screen.findByRole("button", {
      name: "From an agent in an untitled task",
    }),
  ).toBeDefined();
  expect(screen.getByText(/src\/config.ts/)).toBeDefined();
});

it("shows a relayed service change with only confirm actions", async () => {
  await show(relayedChange());
  const source = await screen.findByRole("button", {
    name: "From Scout in Release",
  });
  const section = source.closest("section[data-request-card]");
  if (!(section instanceof HTMLElement))
    throw new Error("Expected request card");
  const question = within(section).getByText("Resolve this issue in Sentry?");
  expect(
    source.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
  expect(within(section).getByText("Checkout error")).toBeDefined();
  expect(
    within(section).getByRole("link", { name: "Sentry" }).getAttribute("href"),
  ).toBe(SENTRY_URL);
  expect(within(section).getByRole("button", { name: "Allow" })).toBeDefined();
  expect(within(section).getByRole("button", { name: "Deny" })).toBeDefined();
  expect(
    within(section).queryByRole("button", { name: /^(Yes|No|Always)/i }),
  ).toBeNull();
});

it("shows relayed listening details and confirm actions on a phone", async () => {
  layout.phone = true;
  await show(relayedListening());
  const source = await screen.findByRole("button", {
    name: "From Scout in Release",
  });
  const section = source.closest("section[data-request-card]");
  if (!(section instanceof HTMLElement))
    throw new Error("Expected request card");
  expect(
    within(section).getByText("Hear all messages in Launch team"),
  ).toBeDefined();
  expect(within(section).getByText(/42 posts in 24 h/)).toBeDefined();
  expect(within(section).getByRole("button", { name: "Allow" })).toBeDefined();
  expect(within(section).getByRole("button", { name: "Deny" })).toBeDefined();
});
