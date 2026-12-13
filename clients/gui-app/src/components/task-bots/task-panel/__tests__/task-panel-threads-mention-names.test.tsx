import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { publishCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import { TaskPanelThreadsTab } from "../task-panel-threads-tab";
import { useOpenTaskBots } from "../use-task-bots";

const EPIC_ID = "epic-threads-preview";
const HOST_ID = "host-1";
const ME = "me";

function Tab(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return <TaskPanelThreadsTab epicId={EPIC_ID} tabId="tab-1" bots={bots} />;
}

// The thread is the person's (My threads) only once they are signed in.
beforeEach(() => {
  useAuthStore.setState({
    profile: { userId: ME, userName: "Person", email: "person@example.com" },
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useAuthStore.setState({ profile: null });
});

describe("a Threads row's subtitle", () => {
  it("keeps the underscore in the name of a mentioned agent and still drops marks around it", () => {
    warmEpic(EPIC_ID, [
      chatProjection("bot-1", {
        title: "Bot",
        userId: ME,
        hostId: HOST_ID,
        chatKind: "bot",
      }),
      chatProjection("thread-1", {
        title: "Thread",
        userId: ME,
        hostId: HOST_ID,
        chatKind: "thread",
        threadOf: "bot-1",
        anchorMessageId: "anchor-1",
      }),
      chatProjection("helper-1", { title: "release_helper", hostId: HOST_ID }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST_ID);
    act(() => {
      handle.store.setState({ snapshotLoaded: true });
    });
    publishCourierThreadSummary(
      { hostId: HOST_ID, chatId: "thread-1" },
      {
        count: 1,
        hasHistory: true,
        newest: {
          author: "you",
          sender: null,
          text: `**ask** @chat:${EPIC_ID}/helper-1 please`,
          at: null,
        },
      },
    );

    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <EpicSessionContext value={handle}>
            <Tab />
          </EpicSessionContext>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText("You: ask @release_helper please")).not.toBeNull();
  });
});
