import "./chat-tile-evicted-send-stubs";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ChatQueueState } from "@traycer/protocol/host/agent/gui/subscribe";
import type { DraftsFindFilesResponse } from "@traycer/protocol/host/drafts/schemas";
import {
  docOfFileNodes,
  fileNodeAttrs,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import { NO_FILES } from "@/lib/composer/message-files";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  openSentDraft,
  selectSentDraftQueue,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { queueOpeningFollowUp } from "../renderers/chat-tile-opening";
import {
  installDeliveryFixture,
  rowFor,
} from "./chat-tile-reconnect-delivery-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  acceptMessage,
  hostChatSettings,
  mountOnItsHost,
  openStreamWith,
  putInComposer,
  sendFramesOf,
  snapshotMessages,
  streams,
  textInContent,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import {
  findFilesTestState,
  HOST_ID,
  MOCK_HOST_BINDING,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";

// The handoff driver checks the request sender through the runtime directly.
vi.mock("@/lib/host/runtime", async (original) => ({
  ...(await original<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => binding,
}));
vi.mock("@/hooks/auth/use-verified-session", async (original) => ({
  ...(await original<typeof import("@/hooks/auth/use-verified-session")>()),
  useSignInLifetimeWhile: (active: boolean) =>
    active ? SAVED_CREATOR_USER_ID : null,
}));
const binding = {
  ...MOCK_HOST_BINDING,
  auth: {
    ...MOCK_HOST_BINDING.auth,
    chosenSignIn: () => ({ userId: SAVED_CREATOR_USER_ID }),
    signInCurrent: () => true,
  },
};
installDeliveryFixture();
afterEach(() => useInitialChatHandoffStore.getState().resetForTests());

const chat = {
  ...CHAT_ADDRESS,
  userId: SAVED_CREATOR_USER_ID,
  hostId: HOST_ID,
};
const sender = { type: "user" as const, userId: chat.userId };
const first = textOnlyDraftOf("Start a new bot");

function pausedQueue(): ChatQueueState {
  return {
    status: "paused",
    pausedReason: "user",
    items: [
      {
        kind: "prompt",
        queueItemId: "held",
        messageId: "paused-prompt",
        message: {
          kind: "user",
          content: textOnlyDraftOf("Older paused prompt"),
          browserAnnotations: [],
        },
        sender,
        settings: hostChatSettings.current,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "paused",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

function enter(text: string) {
  act(() =>
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(text), null),
  );
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
}

async function startWithFollowUp(
  queue: ChatQueueState,
  setup: "ordinary" | "file",
) {
  const locks = installFakeWebLocks();
  onTestFinished(() => {
    locks.releaseAll();
    locks.restore();
  });
  const settings = hostChatSettings.current;
  const messageId = "first-bot-message";
  openSentDraft({
    ...chat,
    draftId: "new-bot",
    content: first,
    browserAnnotations: [],
    settings,
    worktreeIntent: null,
    messageId,
    clientActionId: "first-action",
    createdAt: 1,
  });
  const text = textOnlyDraftOf(FIRST_TEXT);
  const content =
    setup === "file"
      ? {
          ...text,
          content: [
            ...(text.content ?? []),
            ...(docOfFileNodes([fileNodeAttrs({})]).content ?? []),
          ],
        }
      : text;
  expect(
    await queueOpeningFollowUp(
      chat,
      {
        content,
        files: NO_FILES,
        contentText: FIRST_TEXT,
        attachments: [],
        settings,
        deliveryPolicy: "after_turn",
        restore: { content, browserAnnotations: [] },
        restartConfirmed: false,
      },
      false,
    ),
  ).toBe(true);
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  snapshotMessages.push({
    role: "user",
    messageId,
    sender,
    message: { kind: "user", content: first, browserAnnotations: [] },
    timestamp: 2,
    sessionAnchor: null,
  });
  const open = (current: ChatQueueState) =>
    openStreamWith(
      stream,
      {
        queue: current,
        messageDelivery: {
          messageId,
          revision: 2,
          worktreeIntent: null,
          state: { phase: "started", turnId: "t", assistantMessageId: "a" },
        },
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
  // Lose the stream in the same turn as the opening proof, before the driver can drain.
  act(() => {
    open(queue);
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  if (setup === "file") enter(SECOND_TEXT);
  else {
    putInComposer(SECOND_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  }
  return {
    stream,
    grant: () => open(queue),
    open,
    frames: () =>
      sendFramesOf(stream).map((frame) => textInContent(frame.content)),
  };
}

it("keeps a disconnected Enter in the opening queue while a bot starts", async () => {
  const { frames, grant } = await startWithFollowUp(
    {
      status: "idle",
      items: [],
    },
    "ordinary",
  );
  await waitFor(() =>
    expect(
      selectSentDraftQueue(
        useInitialChatHandoffStore.getState(),
        chat,
        chat.chatId,
      )?.followUps,
    ).toHaveLength(2),
  );
  expect(screen.queryByText("Sends when reconnected")).toBeNull();
  expect(frames()).toEqual([]);
  grant();
  await waitFor(() => expect(frames()).toEqual([FIRST_TEXT, SECOND_TEXT]));
});

it.each(["accepted", "refused"] as const)(
  "keeps a disconnected Enter behind a new bot follow-up on a paused queue until it is %s",
  async (outcome) => {
    const { frames, grant, stream } = await startWithFollowUp(
      pausedQueue(),
      "ordinary",
    );
    await screen.findByText("Sends when reconnected");
    expect(frames()).toEqual([]);
    grant();
    await waitFor(() => expect(frames()).toEqual([FIRST_TEXT]));
    expect(
      within(rowFor(SECOND_TEXT)).getByText("Sends after the message above."),
    ).toBeTruthy();
    const sent = sendFramesOf(stream)[0];
    if (outcome === "accepted") acceptMessage(stream, sent);
    else {
      act(() =>
        stream.callbacks.onActionAck({
          ...CHAT_ADDRESS,
          kind: "actionAck",
          hasBinaryPayload: false,
          action: "send",
          clientActionId: sent.clientActionId,
          status: "rejected",
          code: "SEND_REFUSED",
          reason: "folder unavailable",
          backgroundStopTaskIds: [],
          token: null,
        }),
      );
      await waitFor(() =>
        expect(
          textInContent(readComposerDraftSnapshot(CHAT_ADDRESS).content),
        ).toBe(FIRST_TEXT),
      );
    }
    await waitFor(() => expect(frames()).toEqual([FIRST_TEXT, SECOND_TEXT]));
  },
);

it("keeps later Enter behind the offline message when the queue resumes during file supply", async () => {
  const asked = Promise.withResolvers<void>();
  const found = Promise.withResolvers<DraftsFindFilesResponse>();
  findFilesTestState.answer = () => {
    asked.resolve();
    return found.promise;
  };
  onTestFinished(() => {
    findFilesTestState.answer = null;
    found.resolve({ missing: [], unread: [] });
  });
  const queue = pausedQueue();
  const { stream, frames, open } = await startWithFollowUp(queue, "file");
  await screen.findByText("Sends when reconnected");
  open({
    status: "running",
    items: queue.items.map((item) => ({ ...item, status: "pending" as const })),
  });
  await asked.promise;
  await screen.findByText("Sends after the message above.");
  const third = "check the build";
  enter(third);
  await waitFor(() =>
    expect(textInContent(readComposerDraftSnapshot(CHAT_ADDRESS).content)).toBe(
      "",
    ),
  );
  expect(frames()).toEqual([]);
  await act(async () => {
    found.resolve({ missing: [], unread: [] });
    await found.promise;
  });
  await waitFor(() => expect(frames()).toEqual([FIRST_TEXT]));
  acceptMessage(stream, sendFramesOf(stream)[0]);
  await waitFor(() => expect(frames()).toEqual([FIRST_TEXT, SECOND_TEXT]));
  acceptMessage(stream, sendFramesOf(stream)[1]);
  await waitFor(() =>
    expect(frames()).toEqual([FIRST_TEXT, SECOND_TEXT, third]),
  );
});
