import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useStatusWaitingFor } from "@/components/chat/user-row-status-label";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";

/**
 * Whom a waiting message of the person's waits for, in a thread: the bot's
 * own title where the task has loaded the bot, and "the bot" while it has
 * not - never the thread's own title.
 */

const EPIC_ID = "epic-waiting-name";
const HOST = "host-waiting-name";
const BOT = "bot-1";
const THREAD = "thread-1";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function Probe(): React.ReactNode {
  const scope = useCourierChatScopeValue(EPIC_ID, THREAD, HOST, true);
  return (
    <CourierChatScopeContext value={scope}>
      <CourierSkinContext value>
        <WaitingFor botName={scope?.botName ?? null} />
      </CourierSkinContext>
    </CourierChatScopeContext>
  );
}

function WaitingFor(props: {
  readonly botName: string | null;
}): React.ReactNode {
  const waitingFor = useStatusWaitingFor();
  return (
    <>
      <p data-testid="waiting-for">{waitingFor}</p>
      <p data-testid="bot-name">{props.botName}</p>
    </>
  );
}

function renderThread(botLoaded: boolean): void {
  warmEpic(EPIC_ID, [
    ...(botLoaded
      ? [
          chatProjection(BOT, {
            title: "Release helper",
            userId: "owner-1",
            hostId: HOST,
            chatKind: "bot",
          }),
        ]
      : []),
    chatProjection(THREAD, {
      title: "Fix deployment",
      userId: "owner-1",
      hostId: HOST,
      parentId: BOT,
      threadOf: BOT,
      chatKind: "thread",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={handle}>
        <Probe />
      </EpicSessionContext>
    </QueryClientProvider>,
  );
}

describe("a thread's waiting line", () => {
  it("names the bot by its own title once the task has loaded it", () => {
    renderThread(true);

    expect(screen.getByTestId("waiting-for").textContent).toBe(
      "Release helper",
    );
    expect(screen.getByTestId("bot-name").textContent).toBe("Release helper");
  });

  it("says the bot, not the thread's title, while the bot is not loaded", () => {
    renderThread(false);

    expect(screen.getByTestId("waiting-for").textContent).toBe("the bot");
    expect(screen.getByTestId("bot-name").textContent).toBe("Bot");
  });
});
