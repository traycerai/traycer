import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  CHAT_ID,
  CONTENT,
  EPIC_ID,
  HOST_ID,
  openHarness,
  OWNER_ID,
  REACTION_CONTENT,
  SETTINGS,
  type Harness,
} from "./reaction-store-harness";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * A send that is not the composer's (`restore: null`: a person's reaction)
 * neither reads, takes nor waits on the worktree pick staged for the
 * composer's next message, and carries no copy to hand back.
 */

const PICK: WorktreeIntent = {
  entries: [
    {
      kind: "worktree",
      scripts: null,
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "feat-staged",
        source: "main",
        carryUncommittedChanges: false,
      },
    },
  ],
};

const STAGING_KEY: WorktreeStagingKey = {
  surface: "owner",
  hostId: HOST_ID,
  epicId: EPIC_ID,
  ownerKind: "chat",
  ownerId: CHAT_ID,
};

function staged(): WorktreeIntent | undefined {
  return useWorktreeIntentStagingStore.getState().intentByKey[
    worktreeStagingKeyString(STAGING_KEY)
  ];
}

function sendReaction(harness: Harness) {
  return harness.handle.store.getState().sendMessage({
    content: sendable(REACTION_CONTENT),
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: null,
  });
}

function sendTyped(harness: Harness) {
  return harness.handle.store.getState().sendMessage({
    content: sendable(CONTENT),
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: CONTENT, browserAnnotations: [] },
  });
}

let harness: Harness;

beforeEach(() => {
  useWorktreeIntentStagingStore.getState().resetForTests();
  harness = openHarness({});
});
afterEach(() => {
  harness.handle.dispose();
});

describe("a send with nothing of the composer's (restore: null)", () => {
  it("carries no worktree pick, and leaves the staged pick in its slot", () => {
    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, PICK);

    const action = sendReaction(harness);

    expect(action).not.toBeNull();
    const frame = harness.sent.at(-1);
    if (frame?.kind !== "send") throw new Error("expected a send frame");
    expect(frame.worktreeIntent).toBeNull();
    expect(staged()).toEqual(PICK);
    expect(
      useWorktreeIntentStagingStore.getState().consumedForDispatchByKey[
        worktreeStagingKeyString(STAGING_KEY)
      ],
    ).toBeUndefined();
  });

  it("still sends while the staged pick is suspended, and does not wait on it", () => {
    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, PICK);
    useWorktreeIntentStagingStore
      .getState()
      .setSuspendedWorkspacePaths(STAGING_KEY, ["/repo"]);

    const action = sendReaction(harness);

    expect(action).not.toBeNull();
    expect(harness.sent.at(-1)?.kind).toBe("send");
    expect(staged()).toEqual(PICK);
  });

  it("is the composer's send that takes the pick, and is dropped while it is suspended", () => {
    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, PICK);

    const taken = sendTyped(harness);
    const frame = harness.sent.at(-1);
    if (frame?.kind !== "send") throw new Error("expected a send frame");
    expect(taken).not.toBeNull();
    expect(frame.worktreeIntent).toEqual(PICK);
    expect(staged()).toBeUndefined();

    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, PICK);
    useWorktreeIntentStagingStore
      .getState()
      .setSuspendedWorkspacePaths(STAGING_KEY, ["/repo"]);
    const sentBefore = harness.sent.length;
    expect(sendTyped(harness)).toBeNull();
    expect(harness.sent).toHaveLength(sentBefore);
  });

  it("leaves a pending action and a pending user message that carry no restore copy", () => {
    sendReaction(harness);

    const state = harness.handle.store.getState();
    expect(state.pendingUserMessages).toHaveLength(1);
    expect(state.pendingUserMessages[0]?.restore).toBeNull();
    const actions = Object.values(state.pendingActions);
    expect(actions).toHaveLength(1);
    expect(actions[0]?.restore).toBeNull();
  });
});
