import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { toast } from "sonner";
import { isValidElement } from "react";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  HOST_VIEWER_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  clickSend,
  draftOf,
  mountOnItsHost,
  openStream,
  putInComposer,
  resetEvictedSendFixture,
  runningShell,
  sendFramesOf,
  settleEvictedSendHostTier,
  stageRebind,
  streams,
  teardownEvictedSendFixture,
} from "./chat-tile-evicted-send-support";
import {
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
  emitOriginSignInChange,
  originSignInTestState,
} from "./chat-tile-evicted-send-mock-state";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

function reconnectWaitingRows(): HTMLElement[] {
  return screen.queryAllByText("Sends when reconnected");
}

function toastTitles(): string[] {
  return toast.getToasts().flatMap((entry) => {
    const title: unknown = "title" in entry ? entry.title : null;
    if (typeof title === "string") return [title];
    if (
      isValidElement<{ children: unknown }>(title) &&
      typeof title.props.children === "string"
    )
      return [title.props.children];
    return [];
  });
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

async function parkWhileReconnecting(): Promise<void> {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  act(() => {
    streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  putInComposer(FIRST_TEXT);
  clickSend();
  await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(1));
}

describe("reconnect send recovery at chat and sign-in close", () => {
  it.each(["pagehide", "tile unmount"] as const)(
    "returns the pending send to its draft on %s",
    async (closeKind) => {
      await parkWhileReconnecting();

      if (closeKind === "pagehide") {
        act(() => {
          window.dispatchEvent(new Event("pagehide"));
        });
      } else {
        cleanup();
      }

      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
      expect(sendFramesOf(streams[0])).toEqual([]);
    },
  );

  it("restores an ended origin session to its owner's box, warns, and does not resubmit on that user's next sign-in", async () => {
    await parkWhileReconnecting();
    originSignInTestState.generation += 1;
    emitOriginSignInChange();

    await waitFor(() => {
      expect(reconnectWaitingRows()).toHaveLength(0);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
    });
    expect(toastTitles()).toContain(
      "This message wasn't sent: you're signed out.",
    );

    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(FIRST_TEXT));
  });

  it("signs out, unmounts, and restores only into its owner after another user signed in", async () => {
    const locks = installFakeWebLocks();
    onTestFinished(() => {
      locks.releaseAll();
      locks.restore();
    });
    const owners = () =>
      locks.heldNames().filter((n) => n.includes("reconnect-send-owner"));
    await parkWhileReconnecting();
    await waitFor(() => expect(owners()).toHaveLength(1));
    originSignInTestState.generation += 1;
    act(() => useAuthStore.getState().setSignedOut());
    emitOriginSignInChange();
    cleanup();
    await waitFor(() => expect(owners()).toEqual([]));

    originSignInTestState.generation += 1;
    originSignInTestState.userId = "viewer-2";
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "viewer-2",
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: "viewer-2", username: "Viewer" },
    });
    emitOriginSignInChange();
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, draftOf("another user's draft"), null);
    });
    openStream(
      streams[0],
      HOST_VIEWER_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf("another user's draft"));

    originSignInTestState.generation += 1;
    originSignInTestState.userId = SAVED_CREATOR_USER_ID;
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: SAVED_CREATOR_USER_ID,
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: {
        userId: SAVED_CREATOR_USER_ID,
        username: "Owner",
      },
    });
    emitOriginSignInChange();

    await waitFor(() => {
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
    });
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).not.toEqual(draftOf("another user's draft"));
  });

  it("keeps folder consent unanswered across a drop until the person confirms it", async () => {
    stageRebind();
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    putInComposer(SECOND_TEXT);
    clickSend();
    await waitFor(() => expect(reconnectWaitingRows()).toHaveLength(1));

    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      [runningShell()],
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    expect(await screen.findByTestId("teardown-commit-dialog")).not.toBeNull();
    expect(sendFramesOf(stream)).toEqual([]);
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      [runningShell()],
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    expect(screen.getByTestId("teardown-commit-dialog")).not.toBeNull();
    expect(sendFramesOf(stream)).toEqual([]);

    fireEvent.click(screen.getByTestId("teardown-commit-immediate"));
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
  });
});
