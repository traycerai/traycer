import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatSubscribeClientFrame,
  ChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ARTIFACT,
  EPIC_ID,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  openStreamWith,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  putInComposer,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import { drawQueueAsRows } from "./queue-rows-test-support";

type Snapshot = Extract<
  ChatSubscribeServerFrame,
  { readonly kind: "snapshot" }
>["snapshot"];
type PendingApproval = Snapshot["pendingApprovals"][number];

const APPROVAL: PendingApproval = {
  kind: "tool",
  approvalId: "approval-reconnect",
  toolName: "edit",
  description: "Apply change",
  input: null,
  planId: null,
  actions: [],
  requestedAt: 2,
  reason: null,
  reviewing: null,
};

function reconnectWaitingRows(): HTMLElement[] {
  return screen.queryAllByText("Sends when reconnected");
}

function activeTurn(
  turnId: string,
  sameTurnSteeringSupported: boolean,
): ChatActiveTurn {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported,
    turnId,
    status: "running",
    harnessId: "claude",
    model: "haiku",
    profileId: null,
    userMessageId: "message-1",
    startedAt: 2,
    updatedAt: 2,
    reasoningEffort: null,
    serviceTier: null,
  };
}

function sentOfKind<Kind extends ChatSubscribeClientFrame["kind"]>(
  kind: Kind,
): Extract<ChatSubscribeClientFrame, { readonly kind: Kind }>[] {
  return streams[0].sent.filter(
    (
      frame,
    ): frame is Extract<ChatSubscribeClientFrame, { readonly kind: Kind }> =>
      frame.kind === kind,
  );
}

beforeAll(settleEvictedSendHostTier);

beforeEach(drawQueueAsRows);

beforeEach(resetEvictedSendFixture);

afterEach(() => {
  vi.useRealTimers();
  teardownEvictedSendFixture();
});

describe("messages held for a reconnect stay on the message path", () => {
  it("offers recovery at 30 s and disables Stop from known disconnect until open with fresh access", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    openStreamWith(
      stream,
      {
        activeTurn: activeTurn("busy", false),
        runStatus: "running",
        turnInProgress: true,
        sendWouldQueue: true,
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    putInComposer(FIRST_TEXT);
    vi.useFakeTimers();
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(screen.getByTestId("queued-message-in-flight-mark")).toBeTruthy();
    expect(screen.getByText("Sending").closest(".sr-only")).not.toBeNull();
    act(() =>
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(
      screen.getByText("Couldn't check whether this was sent."),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Send again" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    const stop = () => screen.getByRole("button", { name: "Stop" });
    expect(stop().hasAttribute("disabled")).toBe(true);
    fireEvent.click(stop());
    expect(sentOfKind("stop")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    act(() => stream.callbacks.onConnectionStatus("open", null, null, null));
    expect(stop().hasAttribute("disabled")).toBe(true);
    openStreamWith(
      stream,
      {
        activeTurn: activeTurn("busy", false),
        runStatus: "running",
        turnInProgress: true,
        sendWouldQueue: true,
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    expect(sentOfKind("stop")).toEqual([]);
    expect(stop().hasAttribute("disabled")).toBe(false);
    fireEvent.click(stop());
    expect(sentOfKind("stop")).toMatchObject([{ turnId: "busy" }]);
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  });

  it("waits for a pending approval to be answered and cleared, then sends the prompt as a send", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    putInComposer(FIRST_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(1));

    openStreamWith(
      stream,
      { pendingApprovals: [APPROVAL] },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    expect(await screen.findByTestId("approval-prompt")).not.toBeNull();
    expect(stream.sent).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(sentOfKind("approvalDecision")).toHaveLength(1));
    expect(sendFramesOf(stream)).toEqual([]);
    const approvalFrame = sentOfKind("approvalDecision")[0];
    act(() => {
      stream.callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: approvalFrame.clientActionId,
        action: "approvalDecision",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
      stream.callbacks.onApprovalResolved({
        kind: "approvalResolved",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        approvalId: APPROVAL.approvalId,
        decision: { approved: true },
        resolvedAt: 3,
      });
    });
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    expect(textInContent(sendFramesOf(stream)[0].content)).toBe(FIRST_TEXT);
    expect(sentOfKind("interviewAnswer")).toEqual([]);
    expect(sentOfKind("approvalDecision")).toHaveLength(1);
  });

  it("re-enables an unanswered Stop pressed before the disconnect was visible if the same turn is still running", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    const running = () =>
      openStreamWith(
        stream,
        {
          activeTurn: activeTurn("busy", false),
          runStatus: "running",
          turnInProgress: true,
        },
        ADMITTED_SAVED_CREATOR_ACCESS,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
    running();
    const stop = () => screen.getByRole("button", { name: "Stop" });
    fireEvent.click(stop());
    expect(sentOfKind("stop")).toMatchObject([{ turnId: "busy" }]);
    act(() =>
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
    );
    expect(stop().hasAttribute("disabled")).toBe(true);
    running();
    expect(stop().hasAttribute("disabled")).toBe(false);
    expect(sentOfKind("stop")).toHaveLength(1);
    fireEvent.click(stop());
    expect(sentOfKind("stop")).toMatchObject([
      { turnId: "busy" },
      { turnId: "busy" },
    ]);
  });

  it("keeps a Focused steer-capable Enter as after_turn between reopen and fresh access", async () => {
    act(() => setCourierDetailedView(CHAT_ARTIFACT.id, false));
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    openStreamWith(
      stream,
      {
        activeTurn: activeTurn("turn-focused", true),
        runStatus: "running",
        turnInProgress: true,
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });

    act(() => {
      stream.callbacks.onConnectionStatus("open", null, null, null);
    });
    putInComposer(FIRST_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(1));
    expect(sendFramesOf(stream)).toEqual([]);

    openStreamWith(
      stream,
      {
        activeTurn: activeTurn("turn-focused", true),
        runStatus: "running",
        turnInProgress: true,
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    expect(textInContent(sendFramesOf(stream)[0].content)).toBe(FIRST_TEXT);
    expect(sendFramesOf(stream)[0].deliveryPolicy).toBe("after_turn");
  });
});
