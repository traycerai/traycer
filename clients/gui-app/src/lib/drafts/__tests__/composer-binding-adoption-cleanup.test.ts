/**
 * A composer mounted before the account signed in binds its draft's host
 * under no account; sign-in moves that binding to the account. Unmounting the
 * composer afterwards must remove the binding from where it now lives, and
 * only that one.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bindComposerDraftHost,
  composerBoundHostId,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  currentComposerAccountId,
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";

const USER = "user-early-binding";
const ADDRESS = { epicId: "epic-early", chatId: "chat-early" };
const OTHER_ADDRESS = { epicId: "epic-early", chatId: "chat-other" };
const FIRST_HOST = "host-first";
const SECOND_HOST = "host-second";

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@test.dev` },
      { userId, username: userId },
      [],
    );
}

beforeEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  expect(currentComposerAccountId()).toBeNull();
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("a composer host binding made before sign-in", () => {
  it("is adopted by the account at sign-in and is gone once the composer unmounts", () => {
    const unbind = bindComposerDraftHost(ADDRESS, FIRST_HOST);
    signIn(USER);
    expect(composerBoundHostId(ADDRESS)).toBe(FIRST_HOST);
    useComposerDraftStore.getState().replaceDraft(
      ADDRESS,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "draft text" }],
          },
        ],
      },
      null,
    );

    unbind();

    expect(composerBoundHostId(ADDRESS)).toBeNull();
    expect(readComposerDraftSnapshot(ADDRESS).routeHostId).toBe(FIRST_HOST);
  });

  it("is removed without taking a replacement bound after sign-in, or another chat's binding", () => {
    const unbindEarly = bindComposerDraftHost(ADDRESS, FIRST_HOST);
    bindComposerDraftHost(OTHER_ADDRESS, SECOND_HOST);
    signIn(USER);
    const unbindReplacement = bindComposerDraftHost(ADDRESS, FIRST_HOST);

    unbindEarly();

    expect(composerBoundHostId(ADDRESS)).toBe(FIRST_HOST);
    expect(composerBoundHostId(OTHER_ADDRESS)).toBe(SECOND_HOST);
    unbindReplacement();
    expect(composerBoundHostId(ADDRESS)).toBeNull();
  });

  it("is not back when the same account signs out and in again after its composer unmounted", () => {
    const unbind = bindComposerDraftHost(ADDRESS, FIRST_HOST);
    signIn(USER);
    unbind();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    signIn(USER);

    expect(composerBoundHostId(ADDRESS)).toBeNull();
  });
});
