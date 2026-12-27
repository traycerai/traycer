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

beforeEach(resetEvictedSendFixture);

afterEach(() => {
  vi.useRealTimers();
  teardownEvictedSendFixture();
});

describe("messages held for a reconnect stay on the message path", () => {
  it("offers recovery on an unanswered queued prompt after 30 s while the stream is down", async () => {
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
    expect(screen.getByText("Sending").closest(".sr-only")).toBeNull();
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
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    openStreamWith(
      stream,
      {},
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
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

  it("sends Stop for the same running turn on return, then releases the message as next turn", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    openStreamWith(
      stream,
      {
        activeTurn: activeTurn("turn-live", false),
        runStatus: "running",
        turnInProgress: true,
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    putInComposer(FIRST_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    openStreamWith(
      stream,
      {
        activeTurn: activeTurn("turn-live", false),
        runStatus: "running",
        turnInProgress: true,
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => expect(sentOfKind("stop")).toHaveLength(1));
    expect(sendFramesOf(stream)).toEqual([]);

    act(() => {
      stream.callbacks.onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "idle",
        activeTurn: null,
      });
    });
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
    expect(sendFramesOf(stream)[0].deliveryPolicy).toBe("after_turn");
  });

  it("does not send Stop when the reconnect snapshot names a different running turn", async () => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    openStreamWith(
      stream,
      {
        activeTurn: activeTurn("turn-before-drop", false),
        runStatus: "running",
        turnInProgress: true,
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    openStreamWith(
      stream,
      {
        activeTurn: activeTurn("turn-after-drop", false),
        runStatus: "running",
        turnInProgress: true,
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );

    expect(sentOfKind("stop")).toEqual([]);
    expect(sendFramesOf(stream)).toEqual([]);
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
