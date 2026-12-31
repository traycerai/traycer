import { RetryDestination } from "./chat-draft-tile-retry-destination";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { heldCreates } from "./chat-draft-tile-after-send-support";
import {
  bodySeam,
  claudeCatalog,
  CLAUDE_SETTINGS,
  mountDraftTileRig,
  BOT,
  doc,
  EPIC,
  HOST,
  USER,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, onTestFinished, expect, vi } from "vitest";
import { untilClockless } from "@/__tests__/until-clockless";
import { editChatDraft } from "@/stores/task-bots/chat-draft-store";

const phone = vi.hoisted(() => ({ active: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (original) => ({
  ...(await original<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => phone.active,
}));

export { phone };

afterEach(() => {
  phone.active = false;
});

export async function pressSend(
  answer: "retry" | "bot" | "thread" | "refused" | "appended",
) {
  const { useComposerRunSettingsStore } =
    await import("@/stores/composer/composer-run-settings-store");
  const { OpeningIntentStreams } =
    await import("@/providers/opening-intent-streams");
  const registry = await import("@/lib/registries/chat-session-registry");
  const { createLegacyChatStream } =
    await import("@/stores/chats/__tests__/chat-session-test-support");
  const chat = createLegacyChatStream();
  const sessions = registry.getChatSessionRegistry();
  bodySeam.realBody = true;
  const creates = heldCreates();
  const { draft, tabId } = await mountDraftTileRig({
    windowServices: (
      <>
        <OpeningIntentStreams navigate={vi.fn()} />
        {answer === "retry" && <RetryDestination />}
      </>
    ),
    thread:
      answer === "bot"
        ? null
        : {
            botChatId: BOT,
            anchorMessageId: answer === "appended" ? "prior" : null,
            anchorAt: null,
          },
    remoteHosts: [],
    rows:
      answer === "bot"
        ? []
        : [
            chatProjection(BOT, {
              hostId: HOST,
              userId: USER,
              ownedByViewer: true,
              chatKind: "bot",
              title: "Builder",
            }),
          ],
    handlers: {
      ...claudeCatalog(["claude-sonnet"], []),
      ...creates.handlers,
    },
    prepareDraft: async (created) => {
      await editChatDraft(created, { content: doc("sent words") });
      useComposerRunSettingsStore
        .getState()
        .setGlobalRunSettings(HOST, CLAUDE_SETTINGS, 1);
    },
  });
  await untilClockless(
    () =>
      bodySeam.latestProps?.canSubmit === true &&
      !!bodySeam.latestProps.toolbarStore.getState().selection.modelSlug,
  );
  const target = answer === "appended" ? "existing-thread" : draft.chatId;
  registry.__setChatStreamClientFactoryForTests((epic, id, callbacks, host) => {
    expect([epic, id, host]).toEqual([EPIC, target, HOST]);
    return chat.streamClientFactory(epic, id, callbacks);
  });
  onTestFinished(() => {
    registry.__setChatStreamClientFactoryForTests(null);
    sessions.forceRelease(EPIC, target, HOST);
  });
  const send = screen.getByRole("button", { name: "Send" });
  expect(send.hasAttribute("disabled")).toBe(false);
  if (phone.active)
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  fireEvent.pointerDown(send);
  fireEvent.click(send, { detail: 1 });
  async function startRetryTurn() {
    const { emitLegacySnapshot, emitOpeningTurn } =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const address = {
      userId: USER,
      epicId: EPIC,
      chatId: draft.chatId,
      hostId: HOST,
      snapshotHostId: HOST,
    };
    act(() => {
      const callbacks = chat.callbacks();
      emitLegacySnapshot(callbacks, address, {
        pendingFallback: undefined,
        pendingReturn: undefined,
      });
      emitOpeningTurn(callbacks, address, draft.messageId, "retry-turn");
    });
  }

  return { draft, creates, chat, tabId, startRetryTurn };
}
