import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { CourierBubbleActions } from "@/components/courier/courier-bubble-actions";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";

/**
 * "Create thread" on a bot's bubble is offered only while a person may write
 * to the bot, as its message box says: a stated bot is open, and one whose
 * computer runs an older Traycer is not, though it states its kind.
 */

const EPIC_ID = "epic-bubble-thread";
const HOST = "host-bubble";
const BOT = "bot-1";

const CREATES_THREADS = { "epic.createChat": { major: 1, minor: 6 } };

beforeEach(() => {
  recordNegotiatedHostManifest(HOST, CREATES_THREADS);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  resetNegotiatedManifests();
});

function BubbleOfBot(): React.ReactNode {
  // The tile's message-box answer for a bot whose computer states nothing on
  // its stream: its powers as the task reads them.
  const messageInput = useChatPowers(BOT, HOST) === "full";
  const scope = useCourierChatScopeValue(EPIC_ID, BOT, HOST, messageInput);
  if (scope === null) return null;
  return (
    <CourierBubbleActions
      scope={scope}
      author="Bot"
      anchor={{ messageId: "m-1", at: null, text: "hello" }}
      more={{ kind: "none" }}
    />
  );
}

function renderBubble(): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "A bot",
      userId: "owner-1",
      hostId: HOST,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <BubbleOfBot />
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function offersCreateThread(): boolean {
  return screen.queryByRole("button", { name: "Create thread" }) !== null;
}

describe("a bot's bubble", () => {
  it("offers Create thread while the bot is a stated bot a person may write to", () => {
    renderBubble();

    expect(screen.getByRole("button", { name: "Reply" })).not.toBeNull();
    expect(offersCreateThread()).toBe(true);
  });

  it("offers it no more once its computer runs an older Traycer, though it states its kind, and offers it again once that computer serves the migration", () => {
    renderBubble();
    expect(offersCreateThread()).toBe(true);

    // Serves thread creation still, but not the migration: an older Traycer.
    act(() => {
      recordNegotiatedHostManifest(HOST, {
        ...CREATES_THREADS,
        "epic.status.subscribe": { major: 1, minor: 0 },
      });
    });
    expect(offersCreateThread()).toBe(false);
    expect(screen.getByRole("button", { name: "Reply" })).not.toBeNull();

    act(() => {
      recordNegotiatedHostManifest(HOST, {
        ...CREATES_THREADS,
        "epic.status.subscribe": { major: 1, minor: 0 },
        "epic.retryChatMigration": { major: 1, minor: 0 },
      });
    });
    expect(offersCreateThread()).toBe(true);
  });
});
