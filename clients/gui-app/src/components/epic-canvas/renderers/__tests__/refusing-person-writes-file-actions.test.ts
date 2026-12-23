import { describe, expect, it } from "vitest";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import { refusingPersonWrites } from "../chat-tile-session-state";

/**
 * A chat that takes no person's write also takes no person's restore of a
 * checkpoint and no revert of files. `refusingPersonWrites` is the one place
 * every button and armed dialog goes through, read at each call, so these two
 * actions answer `null` (as any action the store refuses) while it holds and
 * go through when it does not. Stop, approvals and the queue's controls stay.
 */

/** Every action answers its own name, so a call through is visible. */
function namedActions(): ChatActions {
  const sent = { clientActionId: "sent", messageId: "m" };
  return {
    sendMessage: () => sent,
    deleteMessageSuffix: () => "deleteMessageSuffix",
    editUserMessage: () => sent,
    revertFileChanges: () => "revertFileChanges",
    stopTurn: () => "stopTurn",
    stopBackgroundItem: () => "stopBackgroundItem",
    stopAllBackgroundItems: () => "stopAllBackgroundItems",
    stopBackgroundSession: () => "stopBackgroundSession",
    pauseQueue: () => "pauseQueue",
    resumeQueue: () => "resumeQueue",
    queueEdit: () => "queueEdit",
    queueSettingsUpdate: () => "queueSettingsUpdate",
    submitQueueEdit: () => "submitQueueEdit",
    checkSendDelivery: () => undefined,
    restampQueuedItemSettings: () => undefined,
    updateActivePermissionMode: () => "updateActivePermissionMode",
    updateActiveProfile: () => "updateActiveProfile",
    queueCancel: () => "queueCancel",
    queueReorder: () => "queueReorder",
    queueSteerNow: () => "queueSteerNow",
    queueAbortSteer: () => "queueAbortSteer",
    approvalDecision: () => "approvalDecision",
    fileEditApprovalDecision: () => "fileEditApprovalDecision",
    restoreCheckpoint: () => "restoreCheckpoint",
    interviewAnswer: () => "interviewAnswer",
    interviewSkip: () => "interviewSkip",
    interviewDeliveryRetry: () => "interviewDeliveryRetry",
    ackFailedSendRestoration: () => undefined,
    ackAcceptedAction: () => undefined,
    takeSetupFailedRestoration: () => null,
    messageDeliveryRestored: () => null,
  };
}

describe("refusingPersonWrites on restoring a checkpoint and reverting files", () => {
  it("refuses both while the chat takes no person's write, read at each call", () => {
    let refused = true;
    const actions = refusingPersonWrites(namedActions(), () => refused);

    expect(actions.restoreCheckpoint("checkpoint-1", true)).toBeNull();
    expect(actions.revertFileChanges(null, null, true)).toBeNull();
    expect(actions.revertFileChanges("m-1", ["/repo/a.ts"], false)).toBeNull();

    refused = false;
    expect(actions.restoreCheckpoint("checkpoint-1", true)).toBe(
      "restoreCheckpoint",
    );
    expect(actions.revertFileChanges(null, null, true)).toBe(
      "revertFileChanges",
    );
  });

  it("passes the arguments through untouched when nothing is refused", () => {
    const calls: unknown[] = [];
    const actions = refusingPersonWrites(
      {
        ...namedActions(),
        restoreCheckpoint: (...args) => {
          calls.push(["restore", ...args]);
          return "restoreCheckpoint";
        },
        revertFileChanges: (...args) => {
          calls.push(["revert", ...args]);
          return "revertFileChanges";
        },
      },
      () => false,
    );

    actions.restoreCheckpoint("checkpoint-1", false);
    actions.revertFileChanges("m-1", ["/repo/a.ts"], true);

    expect(calls).toEqual([
      ["restore", "checkpoint-1", false],
      ["revert", "m-1", ["/repo/a.ts"], true],
    ]);
  });

  it("leaves the actions a person may still take as they are while refused", () => {
    const actions = refusingPersonWrites(namedActions(), () => true);

    expect(actions.stopTurn()).toBe("stopTurn");
    expect(actions.queueCancel("q")).toBe("queueCancel");
    expect(actions.pauseQueue()).toBe("pauseQueue");
  });
});
