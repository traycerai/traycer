/**
 * What a task shows of its chats while another computer serves it and lists
 * none of them: the task's bots, a thread's chip under the message it started
 * from, and another chat's name. The registry, both sessions' stores and their
 * runtime workers are real; the test delivers the successor's list answer.
 */
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CourierThreadChip } from "@/components/courier/courier-thread-chips";
import { useCourierPeerName } from "@/components/courier/courier-peer-name";
import { useCourierChatScopeValue } from "@/components/courier/use-courier-chat-scope";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  chatListRow,
  mountEpicSession,
  openLoadedEpicSessionAtHost,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { FollowMountedEpicSession } from "@/lib/registries/test-support/follow-mounted-epic-session";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const EPIC_ID = "epic-names-over-short-list";
const VIEWER = "user-a";
const ANCHOR = "message-1";
/** The computer the fixture's chats live on. */
const OWN_COMPUTER = "test-host";

beforeEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: VIEWER, userName: VIEWER, email: `${VIEWER}@example.com` },
      { userId: VIEWER, username: VIEWER },
      [],
    );
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
});

function TaskNames(): ReactNode {
  const scope = useCourierChatScopeValue(EPIC_ID, "bot", OWN_COMPUTER, false);
  const bots = useOpenTaskBots(EPIC_ID);
  const peer = useCourierPeerName("other-bot");
  return (
    <>
      <ul aria-label="Bots">
        {bots.map((bot) => (
          <li key={bot.chat.id}>{bot.chat.title}</li>
        ))}
      </ul>
      <p data-testid="peer">{peer}</p>
      {scope === null ? null : (
        <CourierThreadChip scope={scope} anchorId={ANCHOR} align="start" />
      )}
    </>
  );
}

function expectAllNamed(): void {
  expect(
    within(screen.getByRole("list", { name: "Bots" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent)
      .sort(),
  ).toEqual(["Builder", "Reviewer"]);
  expect(screen.getByTestId("peer").textContent).toBe("Reviewer");
  expect(screen.getByRole("button", { name: /Fix the login/ })).not.toBeNull();
}

it("keeps the bots, a thread's chip and another chat's name over an empty list from another computer", async () => {
  const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, OWN_COMPUTER);
  outgoing.store.getState().applyChatRecords(
    [
      { ...chatListRow("bot", "Builder", 1), chatKind: "bot" },
      { ...chatListRow("other-bot", "Reviewer", 1), chatKind: "bot" },
      {
        ...chatListRow("thread", "Fix the login", 1),
        chatKind: "thread",
        parentChatId: "bot",
        threadOf: "bot",
        anchorMessageId: ANCHOR,
      },
    ],
    null,
  );
  mountEpicSession(outgoing);
  const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  render(
    <DragSurface onDrag={() => undefined}>
      <QueryClientProvider client={new QueryClient()}>
        <FollowMountedEpicSession epicId={EPIC_ID}>
          <EpicViewTabContext value={tabId}>
            <TaskNames />
          </EpicViewTabContext>
        </FollowMountedEpicSession>
      </QueryClientProvider>
    </DragSurface>,
  );
  await waitFor(expectAllNamed);

  const successor = openLoadedEpicSessionAtHost(EPIC_ID, "host-elsewhere");
  act(() => {
    replaceMountedEpicSession(outgoing, successor);
    successor.store.getState().applyChatRecords([], null);
    successor.store.getState().markChatRecordListAuthoritative();
  });

  await waitFor(() => {
    expect(successor.store.getState().chatRecordListAuthoritative).toBe(true);
  });
  expectAllNamed();
});
