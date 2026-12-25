import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useCourierComposerSubmit } from "@/components/courier/courier-reply-send";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearCourierReply,
  readCourierReply,
  setCourierReply,
} from "@/stores/courier/courier-reply-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { NO_FILES } from "@/lib/composer/message-files";

/**
 * A message sent in a thread is only the message and its quoted reply: it
 * writes nothing to the thread read store, so replying never makes a thread
 * one of the person's.
 */

const EPIC_ID = "epic-reply-in-thread";
const KEY = { hostId: "host-a", chatId: "thread-1" };
const ME = "user-me";
const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Thanks" }] }],
};

function input(): ChatComposerSubmitInput {
  return {
    content: TYPED,
    files: NO_FILES,
    contentText: "Thanks",
    attachments: [],
    settings: PICKED_SETTINGS,
    deliveryPolicy: "auto",
    restartConfirmed: false,
    restore: { content: TYPED, browserAnnotations: [] },
  };
}

function holdReply(): void {
  setCourierReply(KEY, {
    author: "Release helper",
    text: "Done.",
    quoted: { kind: "block", blockId: "send-1" },
  });
}

/** The submit a message box in the thread gets, and what it was called with. */
function submitInThread(options: {
  readonly editingQueuedMessage: boolean;
  readonly taken: boolean;
}) {
  const sent: ChatComposerSubmitInput[] = [];
  const raw = (message: ChatComposerSubmitInput): boolean => {
    sent.push(message);
    return options.taken;
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EpicSessionContext value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}>
      {children}
    </EpicSessionContext>
  );
  const { result } = renderHook(
    () =>
      useCourierComposerSubmit({
        replyKey: KEY,
        editingQueuedMessage: options.editingQueuedMessage,
        submit: raw,
      }),
    { wrapper },
  );
  return { sent, raw, submit: result.current };
}

beforeEach(() => {
  useAuthStore.setState({ profile: null });
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  useAuthStore.setState({
    profile: { userId: ME, userName: "Person", email: "person@example.com" },
  });
  warmEpic(EPIC_ID, [
    chatProjection("bot-1", { chatKind: "bot", userId: ME }),
    chatProjection("thread-1", {
      chatKind: "thread",
      threadOf: "bot-1",
      userId: ME,
    }),
  ]);
});

afterEach(() => {
  clearCourierReply(KEY);
  coolAllEpics();
  useAuthStore.setState({ profile: null });
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
});

describe("sending in a thread", () => {
  it("writes nothing to the thread read store when the send is taken, and lets the quote go", () => {
    holdReply();
    const before = useThreadReadStore.getState().byChatId;
    const { submit, sent } = submitInThread({
      editingQueuedMessage: false,
      taken: true,
    });

    act(() => {
      void submit(input());
    });

    expect(sent).toHaveLength(1);
    expect(useThreadReadStore.getState().byChatId).toBe(before);
    expect(readCourierReply(KEY)).toBeNull();
  });

  it("writes nothing and keeps the quote when the send is refused", () => {
    holdReply();
    const { submit } = submitInThread({
      editingQueuedMessage: false,
      taken: false,
    });

    act(() => {
      void submit(input());
    });

    expect(useThreadReadStore.getState().byChatId).toEqual({});
    expect(readCourierReply(KEY)).not.toBeNull();
  });

  it("passes a queued message's edit straight through, quote and store untouched", () => {
    holdReply();
    const { submit, raw } = submitInThread({
      editingQueuedMessage: true,
      taken: true,
    });

    expect(submit).toBe(raw);
    act(() => {
      void submit(input());
    });

    expect(useThreadReadStore.getState().byChatId).toEqual({});
    expect(readCourierReply(KEY)).not.toBeNull();
  });
});
