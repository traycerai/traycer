import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  CHAT_ID,
  CONTENT,
  dispatchReaction,
  EPIC_ID,
  openHarness,
  OWNER_ID,
  SETTINGS,
  sentAction,
  type DispatchedSend,
  type Harness,
} from "./reaction-store-harness";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * A send the host refuses. A typed one comes back into the message box with a
 * notice, as it always has. A person's reaction to a bot's message never was
 * text in the box: its refusal is said, in the host's words, and nothing comes
 * back or is kept as a last copy; its mark goes with its row.
 */

/** A typed send, as the composer's: it carries the copy it hands back if it fails. */
function dispatchSend(harness: Harness, content: JsonContent): DispatchedSend {
  harness.handle.store.getState().sendMessage({
    content: sendable(content),
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [] },
  });
  return sentAction(harness);
}

function refuse(
  harness: Harness,
  send: DispatchedSend,
  reason: string | null,
  code: string,
): void {
  harness.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId: send.clientActionId,
    action: "send",
    status: "rejected",
    reason,
    code,
    backgroundStopTaskIds: [],
    token: null,
  });
}

let harness: Harness;

beforeEach(() => {
  harness = openHarness({});
});
afterEach(() => {
  harness.handle.dispose();
});

describe("a refused send", () => {
  it("leaves nothing to restore for a reaction, says the host's reason in one warning, and keeps no last copy", () => {
    const before = harness.handle.store.getState();
    const send = dispatchReaction(harness);

    refuse(
      harness,
      send,
      "That message is not in this conversation.",
      "ACTION_REJECTED",
    );

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration).toBeNull();
    expect(state.lastCopyPrompts).toEqual(before.lastCopyPrompts);
    const notices = state.errorNotices.filter(
      (notice) => notice.clientActionId === send.clientActionId,
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ severity: "warning" });
    expect(notices[0]?.message).toContain(
      "That message is not in this conversation.",
    );
    expect(state.pendingUserMessages).toEqual([]);
  });

  it("says a refused reaction failed as a reaction when the host gives no reason", () => {
    const send = dispatchReaction(harness);

    refuse(harness, send, null, "ACTION_REJECTED");

    const notices = harness.handle.store
      .getState()
      .errorNotices.filter(
        (notice) => notice.clientActionId === send.clientActionId,
      );
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      severity: "warning",
      message: "Couldn't send the reaction.",
    });
  });

  it("hands the composer nothing for a refused reaction: no restoration, no last copy, no pending row", () => {
    const before = harness.handle.store.getState();
    const send = dispatchReaction(harness);
    expect(harness.handle.store.getState().pendingUserMessages).toHaveLength(1);
    expect(
      harness.handle.store.getState().pendingUserMessages[0]?.restore,
    ).toBeNull();

    refuse(harness, send, "Not today.", "ACTION_REJECTED");

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration).toBe(before.failedSendRestoration);
    expect(state.failedSendRestoration).toBeNull();
    expect(state.lastCopyPrompts).toEqual(before.lastCopyPrompts);
    expect(state.pendingUserMessages).toEqual([]);
  });

  it("does not take the slot from a typed send refused earlier, nor give a reaction's refusal a restoration beside it", () => {
    const typed = dispatchSend(harness, CONTENT);
    refuse(harness, typed, "Typed refusal.", "ACTION_REJECTED");
    const held = harness.handle.store.getState().failedSendRestoration;
    expect(held).not.toBeNull();

    const reaction = dispatchReaction(harness);
    refuse(harness, reaction, "Reaction refusal.", "ACTION_REJECTED");

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration).toBe(held);
    expect(
      state.errorNotices.some(
        (notice) =>
          notice.clientActionId === reaction.clientActionId &&
          notice.message.includes("Reaction refusal."),
      ),
    ).toBe(true);
  });

  it("still restores a typed send, with a notice, as before", () => {
    const send = dispatchSend(harness, CONTENT);

    refuse(harness, send, "Typed refusal.", "ACTION_REJECTED");

    const state = harness.handle.store.getState();
    expect(state.failedSendRestoration).toMatchObject({
      clientActionId: send.clientActionId,
      content: CONTENT,
      reason: "Typed refusal.",
    });
    expect(
      state.errorNotices.some(
        (notice) => notice.clientActionId === send.clientActionId,
      ),
    ).toBe(true);
  });

  it("says an evicted chat's refusal of a reaction in the words of any failed send, not the host's raw reason", () => {
    const reaction = dispatchReaction(harness);
    refuse(harness, reaction, "raw host reason", "CHAT_EVICTED_HEAD_MOVED");

    const typed = dispatchSend(harness, CONTENT);
    refuse(harness, typed, "raw host reason", "CHAT_EVICTED_HEAD_MOVED");

    const said = (send: DispatchedSend): string[] =>
      harness.handle.store
        .getState()
        .errorNotices.filter(
          (notice) => notice.clientActionId === send.clientActionId,
        )
        .map((notice) => notice.message);
    expect(said(reaction)).toEqual(["Couldn't send the reaction."]);
    expect(said(typed)).toEqual(["Couldn't send this message."]);
  });

  it("never hands a reaction to the composer from a failed setup", () => {
    const reaction = dispatchReaction(harness);

    expect(
      harness.handle.store
        .getState()
        .takeSetupFailedRestoration(reaction.messageId),
    ).toBeNull();
    expect(harness.handle.store.getState().failedSendRestoration).toBeNull();
  });
});
